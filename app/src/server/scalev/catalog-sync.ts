// Sinkron katalog Scalev ke products + product_map (per toko). Scalev hanya DIBACA. Aturan:
//  - satu varian = satu produk; varian yang sama di toko lain memakai produk yang sama
//  - produk baru berstatus draft dan tidak aktif; HPP, checklist, atribut, PIC dan status jual tidak pernah disentuh
//  - nama dan harga mengikuti Scalev (dari pemetaan Scalev tertua bila produk dipakai beberapa toko)
//  - tidak ada penghapusan: varian yang hilang hanya ditandai
// Seluruh katalog diambil dulu, lalu diterapkan dalam satu transaksi berkunci. Dry-run = transaksi yang dibatalkan.
// Penerapan hanya di live: database APP_MODE=test bisa memuat data Scalev nyata (staging). Di luar live katalog nyata
// hanya boleh dibandingkan (rencanaNyata), dan katalog sintetis hanya diterapkan tes dengan NG_KATALOG_FIXTURE=1.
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
  /** Katalog yang sudah diambil pemanggil (baca-saja staging). Tidak pernah diterapkan di luar live. */
  katalog?: VarianKatalog[];
}

type Hitungan = Pick<RingkasanKatalog, "baru" | "berubah" | "hilang" | "tidak_cocok" | "bentrok"> & { rincian: NonNullable<RingkasanKatalog["rincian"]> };

async function terapkanKatalog(tx: Queryable, storeUuid: string, varian: VarianKatalog[], now: Date): Promise<Hitungan> {
  await tx.query(KUNCI_KATALOG);
  const h: Hitungan = { baru: 0, berubah: 0, hilang: 0, tidak_cocok: 0, bentrok: 0, rincian: { baru: [], berubah: [], hilang: [] } };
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
      h.rincian.baru.push(v.nama);
      // Order lama yang menunggu pemetaan ikut terhubung; baris yang sudah berproduk tidak diubah.
      await tx.query("update order_items set product_id = $3 where store_id = $1 and external_variant_id = $2 and product_id is null", [storeUuid, v.variantId, produk.id]);
    }
    const meta = await tx.query(
      `update product_map set source = 'scalev', missing_at = null, item_type = $3, jenis = $4, external_product_id = $5, external_ref = $6, external_price = $7, image_url = $8
        where store_id = $1 and external_variant_id = $2
          and (source, item_type, jenis, external_product_id, external_ref, external_price, missing_at, image_url)
              is distinct from ('scalev', $3::text, $4::text, $5::text, $6::text, $7::bigint, null::timestamptz, $8::text)`,
      [storeUuid, v.variantId, v.itemType, v.jenis, v.productId, v.ref, v.harga, v.gambar ?? null],
    );
    const map = (await maybeOne<{ id: string; product_id: string }>(tx, "update product_map set synced_at = $3 where store_id = $1 and external_variant_id = $2 returning id, product_id", [storeUuid, v.variantId, now]))!;
    const prod = await tx.query(
      `update products p set name = $2, price = coalesce($3::bigint, p.price), revision = p.revision + 1
        where p.id = $1 and (p.name, p.price) is distinct from ($2::text, coalesce($3::bigint, p.price))
          and $4::uuid = (select m.id from product_map m where m.product_id = p.id and m.source = 'scalev' and m.missing_at is null order by m.created_at, m.id limit 1)`,
      [map.product_id, v.nama, v.harga, map.id],
    );
    if (!baru && (meta.rowCount || prod.rowCount)) {
      h.berubah++;
      h.rincian.berubah.push(v.nama);
    }
  }
  const ids = varian.map((v) => v.variantId);
  h.rincian.hilang = (await rows<{ name: string }>(tx, "update product_map m set missing_at = $3 from products p where p.id = m.product_id and m.store_id = $1 and m.source = 'scalev' and m.missing_at is null and m.external_variant_id <> all($2::text[]) returning p.name", [storeUuid, ids, now])).map((r) => r.name);
  h.hilang = h.rincian.hilang.length;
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
  const sumber = typeof conn.capabilities.store_id === "string" ? "connections.capabilities.store_id" : "stores.external_id";
  return ambilKatalog(client, storeId, undefined, `${sumber} toko ${toko.code}`);
}

class Batal {
  constructor(readonly ringkasan: RingkasanKatalog) {}
}

export async function sinkronToko(pool: Pool, toko: TokoKatalog, o: OpsiSinkron): Promise<RingkasanKatalog> {
  if (o.terapkan && o.env.mode !== "live" && (o.katalog || process.env.NG_KATALOG_FIXTURE !== "1")) {
    throw new ConnectorDisabledError("Penerapan katalog hanya di APP_MODE=live. Untuk melihat katalog Scalev nyata di staging: npm run katalog:scalev -- --sumber=scalev (baca saja)");
  }
  const now = o.now ?? new Date();
  const conn = await maybeOne<Koneksi>(pool, "select id::text, mode, secret_ref, capabilities from connections where store_id = $1 and provider = 'scalev' and enabled order by (mode = 'live') desc, created_at, id limit 1", [toko.id]);
  const catat = (tx: Queryable, status: "succeeded" | "failed", baris: number, errors: string[]) =>
    conn
      ? tx.query(
          "insert into sync_runs (connection_id, kind, started_at, finished_at, request_scope, row_count, errors, status) values ($1, $2, $3, $3, $4::jsonb, $5, $6::jsonb, $7)",
          [conn.id, o.kind ?? "manual", now, JSON.stringify({ what: "catalog" }), baris, JSON.stringify(errors), status],
        )
      : Promise.resolve();
  try {
    const varian = o.katalog ?? (await katalogToko(toko, conn, o));
    // Katalog kosong hampir pasti salah toko atau bentuk respons; jangan tandai semuanya hilang.
    if (!varian.length) throw new PayloadInvalidError("Katalog Scalev kosong untuk toko ini. Tidak ada yang diubah.");
    return await withTx(async (tx) => {
      const h = await terapkanKatalog(tx, toko.id, varian, now);
      const r: RingkasanKatalog = {
        toko: toko.code, simulasi: !o.katalog && o.env.mode !== "live", disimpan: o.terapkan, varian: varian.length, ...h,
        tanpa_harga: varian.filter((v) => v.harga === null).length,
        fisik: varian.filter((v) => v.itemType === "physical").length,
      };
      const url = varian.flatMap((v) => (v.gambar ? [v.gambar] : []));
      if (url.length) r.gambar = { varian: url.length, host: [...new Set(url.map((u) => new URL(u).host))].sort() };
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
        and (not $2 or exists (select 1 from connections c where c.store_id = s.id and c.provider = 'scalev' and c.mode = 'live' and c.enabled))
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

export interface RencanaNyata extends RingkasanKatalog {
  /** Nilai filter store_id yang dikirim ke Scalev; null = tanpa filter. */
  filter_toko: string | null;
  /** ID varian pada order di database (orderlines[].variant) dibanding ID varian katalog. */
  varian_order: { total: number; cocok: number };
}

/** Baca-saja untuk staging: katalog Scalev nyata dibandingkan dengan database. Selalu dry-run. */
export async function rencanaNyata(
  pool: Pool,
  client: Pick<HttpScalevReadClient, "listProducts" | "getProduct">,
  o: { env: OpsiSinkron["env"]; kode?: string | null; storeId?: string | null; onSample?: Parameters<typeof ambilKatalog>[2] },
): Promise<{ hasil: RencanaNyata[]; galat: { toko: string; pesan: string }[] }> {
  const toko = await rows<TokoKatalog & { store_id: string | null }>(
    pool,
    `select s.id, s.code, s.external_id,
            (select c.capabilities->>'store_id' from connections c where c.store_id = s.id and c.provider = 'scalev' and c.enabled order by (c.mode = 'live') desc, c.created_at, c.id limit 1) as store_id
       from stores s where s.status = 'active' and ($1::text is null or s.code = $1) order by s.code`,
    [o.kode ?? null],
  );
  if (o.storeId && toko.length > 1) throw new Error("SCALEV_STORE_ID hanya untuk satu toko; tambahkan --toko <kode>.");
  const out: Awaited<ReturnType<typeof rencanaNyata>> = { hasil: [], galat: [] };
  for (const t of toko) {
    try {
      const filter = o.storeId ?? t.store_id ?? t.external_id;
      const sumber = o.storeId ? "SCALEV_STORE_ID" : `${t.store_id ? "connections.capabilities.store_id" : "stores.external_id"} toko ${t.code}`;
      const katalog = await ambilKatalog(client, filter, o.onSample, sumber);
      const r = await sinkronToko(pool, t, { env: o.env, terapkan: false, katalog });
      const order = await rows<{ v: string }>(pool, "select distinct external_variant_id as v from order_items where store_id = $1", [t.id]);
      const ada = new Set(katalog.map((v) => v.variantId));
      out.hasil.push({ ...r, filter_toko: filter, varian_order: { total: order.length, cocok: order.filter((x) => ada.has(x.v)).length } });
    } catch (e) {
      out.galat.push({ toko: t.code, pesan: safeErrorMessage(e) });
    }
  }
  return out;
}
