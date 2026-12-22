// Sinkron katalog Scalev ke products + product_map (per toko). Scalev hanya DIBACA. Aturan:
//  - satu varian = satu produk; varian yang sama di toko lain memakai produk yang sama
//  - produk baru berstatus draft dan tidak aktif; HPP, checklist, atribut, PIC dan status jual tidak pernah disentuh
//  - nama dan harga mengikuti Scalev (dari pemetaan Scalev tertua bila produk dipakai beberapa toko)
//  - tidak ada penghapusan: varian yang hilang hanya ditandai
// Seluruh katalog diambil dulu, lalu diterapkan dalam satu transaksi berkunci. Dry-run = transaksi yang dibatalkan.
// Di luar live sumbernya katalog sintetis, jadi penerapan ditolak: database APP_MODE=test bisa memuat data Scalev nyata
// (staging). Hanya tes dan seed yang memasang NG_KATALOG_FIXTURE=1.
import type { Pool } from "pg";
import type { RingkasanKatalog } from "@/types/produk";
import { audit } from "../audit";
import { appendOutbox } from "../db/outbox";
import { maybeOne, rows, toSafeInt, withTx, type Queryable } from "../db/tx";
import type { Env } from "../env";
import { ambilKatalog, katalogSintetis, type VarianKatalog } from "./catalog";
import { ConnectorDisabledError, PayloadInvalidError, safeErrorMessage } from "./errors";
import { createReadClientForConnection, type ConnectionForClient, type HttpScalevReadClient } from "./read-client";

export const KUNCI_KATALOG = "select pg_advisory_xact_lock(hashtext('ngajigaes:katalog'))";

export interface TokoKatalog {
  id: string;
  code: string;
  external_id: string | null;
}

export interface OpsiSinkron {
  env: Pick<Env, "mode" | "connectorsEnabled">;
  terapkan: boolean;
  actorId?: string | null;
  kind?: "manual" | "daily";
  now?: Date;
  fetchImpl?: typeof fetch;
}

type Hitungan = Pick<RingkasanKatalog, "baru" | "berubah" | "hilang" | "tidak_cocok" | "bentrok">;

async function terapkanKatalog(tx: Queryable, storeUuid: string, varian: VarianKatalog[], now: Date): Promise<Hitungan> {
  await tx.query(KUNCI_KATALOG);
  const h: Hitungan = { baru: 0, berubah: 0, hilang: 0, tidak_cocok: 0, bentrok: 0 };
  const ada = new Set((await rows<{ v: string }>(tx, "select external_variant_id as v from product_map where store_id = $1 for update", [storeUuid])).map((r) => r.v));
  for (const v of varian) {
    const baru = !ada.has(v.variantId);
    if (baru) {
      const produk =
        (await maybeOne<{ id: string }>(tx, "select product_id as id from product_map where external_variant_id = $1 order by created_at, id limit 1", [v.variantId])) ??
        (await maybeOne<{ id: string }>(tx, "insert into products (sku, name, price) values ($1, $2, $3) on conflict (sku) do update set sku = excluded.sku returning id", [`SCV-${v.variantId}`, v.nama, v.harga ?? 0]))!;
      const ins = await tx.query("insert into product_map (store_id, product_id, external_variant_id, source) values ($1, $2, $3, 'scalev') on conflict do nothing", [storeUuid, produk.id, v.variantId]);
      if (!ins.rowCount) {
        h.bentrok++; // produk itu sudah dipetakan ke varian lain di toko ini
        continue;
      }
      h.baru++;
      // Order lama yang menunggu pemetaan ikut terhubung; baris yang sudah berproduk tidak diubah.
      await tx.query("update order_items set product_id = $3 where store_id = $1 and external_variant_id = $2 and product_id is null", [storeUuid, v.variantId, produk.id]);
    }
    const meta = await tx.query(
      `update product_map set source = 'scalev', missing_at = null, item_type = $3, jenis = $4, external_product_id = $5, external_ref = $6, external_price = $7
        where store_id = $1 and external_variant_id = $2
          and (source, item_type, jenis, external_product_id, external_ref, external_price, missing_at)
              is distinct from ('scalev', $3::text, $4::text, $5::text, $6::text, $7::bigint, null::timestamptz)`,
      [storeUuid, v.variantId, v.itemType, v.jenis, v.productId, v.ref, v.harga],
    );
    const map = (await maybeOne<{ id: string; product_id: string }>(tx, "update product_map set synced_at = $3 where store_id = $1 and external_variant_id = $2 returning id, product_id", [storeUuid, v.variantId, now]))!;
    const prod = await tx.query(
      `update products p set name = $2, price = coalesce($3::bigint, p.price), revision = p.revision + 1
        where p.id = $1 and (p.name, p.price) is distinct from ($2::text, coalesce($3::bigint, p.price))
          and $4::uuid = (select m.id from product_map m where m.product_id = p.id and m.source = 'scalev' and m.missing_at is null order by m.created_at, m.id limit 1)`,
      [map.product_id, v.nama, v.harga, map.id],
    );
    if (!baru && (meta.rowCount || prod.rowCount)) h.berubah++;
  }
  const ids = varian.map((v) => v.variantId);
  h.hilang = (await tx.query("update product_map set missing_at = $3 where store_id = $1 and source = 'scalev' and missing_at is null and external_variant_id <> all($2::text[])", [storeUuid, ids, now])).rowCount ?? 0;
  h.tidak_cocok = toSafeInt((await maybeOne<{ n: string }>(tx, "select count(*)::text as n from product_map where store_id = $1 and source = 'manual' and external_variant_id <> all($2::text[])", [storeUuid, ids]))!.n);
  if (h.baru || h.berubah || h.hilang) await appendOutbox(tx, storeUuid, "product", null);
  return h;
}

type Koneksi = ConnectionForClient;

async function katalogToko(toko: TokoKatalog, conn: Koneksi | null, o: OpsiSinkron): Promise<VarianKatalog[]> {
  if (o.env.mode !== "live") return katalogSintetis();
  if (!o.env.connectorsEnabled || !conn || conn.mode !== "live") throw new ConnectorDisabledError("Sinkron katalog butuh koneksi Scalev live untuk toko ini dan CONNECTORS_ENABLED=true.");
  const client = createReadClientForConnection(conn, o.env, { fetchImpl: o.fetchImpl }) as HttpScalevReadClient;
  const storeId = typeof conn.capabilities.store_id === "string" ? conn.capabilities.store_id : toko.external_id;
  // Tanpa filter toko, katalog toko lain akan ikut terpetakan ke toko ini.
  if (!storeId) throw new ConnectorDisabledError("ID toko Scalev (id_scalev) belum diisi untuk toko ini.");
  return ambilKatalog(client, storeId);
}

class Batal {
  constructor(readonly ringkasan: RingkasanKatalog) {}
}

export async function sinkronToko(pool: Pool, toko: TokoKatalog, o: OpsiSinkron): Promise<RingkasanKatalog> {
  if (o.terapkan && o.env.mode !== "live" && process.env.NG_KATALOG_FIXTURE !== "1") {
    throw new ConnectorDisabledError("Sinkron katalog butuh konektor Scalev live; di staging pakai dry-run skrip.");
  }
  const now = o.now ?? new Date();
  const conn = await maybeOne<Koneksi>(pool, "select id::text, mode, secret_ref, capabilities from connections where store_id = $1 and provider = 'scalev' order by (mode = 'live') desc, created_at, id limit 1", [toko.id]);
  const catat = (tx: Queryable, status: "succeeded" | "failed", baris: number, errors: string[]) =>
    conn
      ? tx.query(
          "insert into sync_runs (connection_id, kind, started_at, finished_at, request_scope, row_count, errors, status) values ($1, $2, $3, $3, $4::jsonb, $5, $6::jsonb, $7)",
          [conn.id, o.kind ?? "manual", now, JSON.stringify({ what: "catalog" }), baris, JSON.stringify(errors), status],
        )
      : Promise.resolve();
  try {
    const varian = await katalogToko(toko, conn, o);
    // Katalog kosong hampir pasti salah toko atau bentuk respons; jangan tandai semuanya hilang.
    if (!varian.length) throw new PayloadInvalidError("Katalog Scalev kosong untuk toko ini. Tidak ada yang diubah.");
    return await withTx(async (tx) => {
      const h = await terapkanKatalog(tx, toko.id, varian, now);
      const r: RingkasanKatalog = {
        toko: toko.code, simulasi: o.env.mode !== "live", disimpan: o.terapkan, varian: varian.length, ...h,
        tanpa_harga: varian.filter((v) => v.harga === null).length,
        fisik: varian.filter((v) => v.itemType === "physical").length,
      };
      if (!o.terapkan) throw new Batal(r);
      await catat(tx, "succeeded", r.varian, []);
      await audit(tx, { action: "catalog.sync", entity: "store", entityId: toko.code, storeUuid: toko.id, actorId: o.actorId ?? null, after: r });
      return r;
    }, pool);
  } catch (e) {
    if (e instanceof Batal) return e.ringkasan;
    if (o.terapkan) await catat(pool, "failed", 0, [safeErrorMessage(e)])?.catch(() => undefined);
    throw e;
  }
}

/** Semua toko aktif (atau satu kode). Di live hanya toko yang punya koneksi Scalev live. Galat satu toko tidak menghentikan yang lain. */
export async function sinkronSemuaToko(pool: Pool, o: OpsiSinkron, kode: string | null = null): Promise<{ hasil: RingkasanKatalog[]; galat: { toko: string; pesan: string }[] }> {
  const toko = await rows<TokoKatalog>(
    pool,
    `select s.id, s.code, s.external_id from stores s
      where s.status = 'active' and ($1::text is null or s.code = $1)
        and (not $2 or exists (select 1 from connections c where c.store_id = s.id and c.provider = 'scalev' and c.mode = 'live'))
      order by s.code`,
    [kode, o.env.mode === "live"],
  );
  const out: Awaited<ReturnType<typeof sinkronSemuaToko>> = { hasil: [], galat: [] };
  for (const t of toko) {
    try {
      out.hasil.push(await sinkronToko(pool, t, o));
    } catch (e) {
      out.galat.push({ toko: t.code, pesan: safeErrorMessage(e) });
    }
  }
  return out;
}
