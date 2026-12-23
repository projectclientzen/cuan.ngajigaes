// Membandingkan keputusan dengan isi database, lalu (bila diminta) menerapkannya. Penulisan memakai layanan domain bila ada
// (target, HPP, bundel, pengaturan operasi). Toko, pengguna, hak akses dan produk baru belum punya layanan, jadi SQL di sini.
import type { Client } from "pg";
import { z } from "zod";
import { alertConfigSchema, PROPOSED_ALERT_CONFIG } from "../../src/domain/alerts";
import { permissionsOf } from "../../src/domain/permissions";
import { PROPOSED_RETENTION, retentionPolicySchema, RETENTION_KINDS } from "../../src/domain/retention";
import { KEPUTUSAN_KEY } from "../../src/domain/saran";
import { ALERT_SETTING_KEY } from "../../src/server/alerts/service";
import { audit } from "../../src/server/audit";
import type { AuthContext } from "../../src/server/auth";
import { UNRESTRICTED } from "../../src/server/auth-grants";
import { maybeOne, rows, toSafeInt } from "../../src/server/db/tx";
import { createPgFinanceSource } from "../../src/server/finance/pg";
import { pgSettings } from "../../src/server/ops/settings";
import { getPlanStore, type PlanBasis } from "../../src/server/plans";
import { RETENTION_SETTING_KEY } from "../../src/server/privacy/retention";
import { createPgStore } from "../../src/server/produk/store-pg";
import { KUNCI_KATALOG } from "../../src/server/scalev/catalog-sync";
import { konfigurasiAlarm, PERAN, peranDiToko, retensiDari, semuaPeran, type Keputusan } from "./skema";

const ALASAN = "Impor keputusan aktivasi B1–B5";
/** Butir yang disimpan di ops_settings; hanya DIPAKAI (mesin saran iklan) yang mengubah perilaku aplikasi. */
const DIPAKAI = ["B1.6", "B1.7", "B1.8"] as const;
const HANYA_DICATAT = ["B2.2", "B2.3", "B3.4", "B3.5", "B3.6", "B3.7", "B5.2", "B5.6"] as const;

export interface Perubahan {
  butir: string;
  teks: string;
}
export interface Hasil {
  perubahan: Perubahan[];
  catatan: string[];
}

interface Langkah extends Perubahan {
  jalankan: () => Promise<void>;
}

const rp = (n: number): string => `Rp${n.toLocaleString("id-ID")}`;
const stabil = (v: unknown): string =>
  JSON.stringify(v, (_k, x: unknown) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x));

/** Harus dipanggil di dalam `dalamSatuTransaksi`. */
export async function prosesKeputusan(tx: Client, k: Keputusan, terapkan: boolean): Promise<Hasil> {
  if (terapkan) {
    await tx.query("select pg_advisory_xact_lock(hashtext('ngajigaes:aktivasi'))");
    await tx.query(KUNCI_KATALOG); // sinkron katalog Scalev tidak boleh berjalan di tengah impor
  }
  const langkah: Langkah[] = [];
  const catatan: string[] = [];
  const tambah = (butir: string, teks: string, jalankan: () => Promise<void>) => langkah.push({ butir, teks, jalankan });
  const kodeToko = k["B1.1"].map((t) => t.kode);

  const idToko = async (code: string) => (await maybeOne<{ id: string }>(tx, "select id from stores where code = $1", [code]))?.id ?? null;
  const idUser = async (l: string) => (await maybeOne<{ id: string }>(tx, "select id from users where login = $1", [l]))?.id ?? null;
  const idProduk = async (s: string) => (await maybeOne<{ id: string }>(tx, "select id from products where sku = $1", [s]))?.id ?? null;
  const pelaku = async () => (await idUser(k.pemilik_utama))!;
  const nama = k["B2.1"].find((o) => o.login === k.pemilik_utama)!.nama;
  const ctx = async (code: string): Promise<AuthContext> => ({
    user: { id: await pelaku(), login: k.pemilik_utama, name: nama, initials: "", role: "owner", roles: ["owner"] },
    role: "owner",
    storeId: code,
    storeUuid: (await idToko(code))!,
    grants: UNRESTRICTED,
    permissions: permissionsOf("owner"),
    simulation: false,
    sessionId: null,
    mfaVerifiedAt: null,
  });
  const catat = async (entity: string, entityId: string, action: string, before: unknown, after: unknown, store: string | null = null) =>
    audit(tx, { action, entity, entityId, storeUuid: store, actorId: await pelaku(), before, after, reason: ALASAN });

  // ---------- B2.1, B2.3, B2.5 pengguna ----------
  // Pemilik utama dibuat lebih dulu karena menjadi pelaku audit.
  const orang = [...k["B2.1"]].sort((a, b) => Number(b.login === k.pemilik_utama) - Number(a.login === k.pemilik_utama));
  for (const o of orang) {
    const urut = semuaPeran(o);
    const roles = urut.map((p) => PERAN[p]);
    const mfa = roles.includes("owner") || roles.includes("finance");
    for (const t of o.toko) {
      const di = peranDiToko(o, t);
      if (di.includes("cs") && !di.includes("pemilik") && di.length > 1) catatan.push(`B2.1: ${o.login} di ${t} memegang CS bersama peran lain: larangan CS tetap berlaku (tidak bisa tandai lunas, ekspor tanpa identitas penuh).`);
    }
    const u = await maybeOne<{ id: string; display_name: string; initials: string; roles: string[]; active: boolean; mfa_required: boolean; password_hash: string | null }>(
      tx, "select id, display_name, initials, roles, active, mfa_required, password_hash from users where login = $1", [o.login]);
    if (!u) {
      tambah("B2.1", `buat pengguna ${o.login} (${urut.join(" + ")})${mfa ? ", MFA wajib" : ""}, belum bisa masuk sampai sandi diatur`, async () => {
        const r = await maybeOne<{ id: string }>(tx, "insert into users (login, display_name, initials, roles, mfa_required) values ($1, $2, $3, $4, $5) returning id", [o.login, o.nama, o.inisial, roles, mfa]);
        await catat("user", r!.id, "aktivasi.user.create", null, { roles, mfa_required: mfa });
      });
      catatan.push(`Atur sandi: npm run aktivasi:atur-sandi -- --login ${o.login}`);
    } else {
      if (u.password_hash === null) catatan.push(`Atur sandi: npm run aktivasi:atur-sandi -- --login ${o.login}`);
      if (u.display_name !== o.nama || u.initials !== o.inisial || u.roles.join() !== roles.join() || !u.active || u.mfa_required !== mfa) {
        tambah("B2.1", `ubah pengguna ${o.login}: peran ${u.roles.join("+")} → ${roles.join("+")}${u.active ? "" : ", diaktifkan lagi"}`, async () => {
          await tx.query("update users set display_name = $2, initials = $3, roles = $4, active = true, mfa_required = $5 where id = $1", [u.id, o.nama, o.inisial, roles, mfa]);
          await catat("user", u.id, "aktivasi.user.update", { roles: u.roles, active: u.active, mfa_required: u.mfa_required }, { roles, active: true, mfa_required: mfa });
        });
      }
    }
  }

  // ---------- B1.1 toko ----------
  for (const t of k["B1.1"]) {
    const ada = await maybeOne<{ id: string; name: string; external_id: string | null; status: string }>(tx, "select id, name, external_id, status from stores where code = $1", [t.kode]);
    if (ada?.status === "archived") throw new Error(`B1.1: toko "${t.kode}" berstatus arsip. Aktifkan dulu atau pakai kode lain.`);
    if (!ada) {
      tambah("B1.1", `buat toko ${t.kode}`, async () => {
        await tx.query("insert into stores (code, name, external_id) values ($1, $2, $3)", [t.kode, t.nama, t.id_scalev ?? null]);
        await catat("store", t.kode, "aktivasi.store.create", null, { code: t.kode, scalev: t.id_scalev ?? null }, await idToko(t.kode));
      });
    } else if (ada.name !== t.nama || (t.id_scalev !== undefined && ada.external_id !== t.id_scalev)) {
      tambah("B1.1", `ubah nama atau ID Scalev toko ${t.kode}`, async () => {
        await tx.query("update stores set name = $2, external_id = coalesce($3, external_id) where id = $1", [ada.id, t.nama, t.id_scalev ?? null]);
        await catat("store", t.kode, "aktivasi.store.update", { scalev: ada.external_id }, { scalev: t.id_scalev ?? ada.external_id }, ada.id);
      });
    }
  }

  // ---------- B3.1 SKU dan pemetaan ----------
  // Produk hasil sinkron Scalev (SKU "SCV-<id varian>") dicocokkan lewat ID varian dan dipakai ulang, tidak digandakan.
  const dipakai = new Set<string>();
  for (const p of k["B3.1"]) {
    type Produk = { id: string; sku: string; name: string; price: string; sales_status: string };
    const KOLOM = "pr.id, pr.sku, pr.name, pr.price::text, pr.sales_status";
    let ada = await maybeOne<Produk>(tx, `select ${KOLOM} from products pr where pr.sku = $1`, [p.sku]);
    let ambil = false;
    for (const [code, varian] of ada ? [] : Object.entries(p.varian_scalev)) {
      const r = await maybeOne<Produk>(tx, `select ${KOLOM} from product_map m join stores s on s.id = m.store_id join products pr on pr.id = m.product_id where s.code = $1 and m.external_variant_id = $2 and pr.sku = 'SCV-' || m.external_variant_id`, [code, varian]);
      if (!r || dipakai.has(r.id)) continue;
      ada = r;
      ambil = true;
      break;
    }
    if (ada) dipakai.add(ada.id);

    if (!ada) {
      tambah("B3.1", `buat produk ${p.sku} seharga ${rp(p.harga)}`, async () => {
        await tx.query("insert into products (sku, name, price, sales_status) values ($1, $2, $3, 'active')", [p.sku, p.nama, p.harga]);
        await catat("product", p.sku, "aktivasi.product.create", null, { price: p.harga });
      });
    } else {
      const { id, sku: lama, sales_status: status } = ada;
      if (ambil) {
        tambah("B3.1", `pakai produk hasil sinkron Scalev ${lama} sebagai ${p.sku}`, async () => {
          await tx.query("update products set sku = $2, sales_status = case when sales_status = 'inactive' then 'active' else sales_status end, revision = revision + 1 where id = $1", [id, p.sku]);
          await catat("product", p.sku, "aktivasi.product.adopt", { sku: lama, sales_status: status }, { sku: p.sku });
        });
      }
      // Nama dan harga produk yang tersinkron mengikuti Scalev; berkas hanya mengisi harga bila Scalev tidak punya.
      const scalev = await maybeOne<{ external_price: string | null }>(tx, "select external_price::text from product_map where product_id = $1 and source = 'scalev' order by created_at, id limit 1", [id]);
      const nama = scalev ? ada.name : p.nama;
      const harga = scalev?.external_price != null ? toSafeInt(ada.price) : p.harga;
      if (scalev && (ada.name !== p.nama || toSafeInt(ada.price) !== p.harga)) catatan.push(`B3.1: ${p.sku} mengikuti nama/harga Scalev (${ada.name}, ${rp(toSafeInt(ada.price))}); nilai di berkas tidak dipakai.`);
      if (ada.name !== nama || toSafeInt(ada.price) !== harga) {
        const sebelum = toSafeInt(ada.price);
        tambah("B3.1", `ubah produk ${p.sku}: harga ${rp(sebelum)} → ${rp(harga)}`, async () => {
          await tx.query("update products set name = $2, price = $3, revision = revision + 1 where id = $1", [id, nama, harga]);
          await catat("product", p.sku, "aktivasi.product.update", { price: sebelum }, { price: harga });
        });
      }
    }

    for (const [code, varian] of Object.entries(p.varian_scalev)) {
      const map = ada
        ? await maybeOne<{ external_variant_id: string }>(tx, "select m.external_variant_id from product_map m join stores s on s.id = m.store_id where s.code = $1 and m.product_id = $2", [code, ada.id])
        : null;
      if (map?.external_variant_id === varian) continue;
      const pemakai = await maybeOne<{ id: string; sku: string }>(
        tx, "select pr.id, pr.sku from product_map m join stores s on s.id = m.store_id join products pr on pr.id = m.product_id where s.code = $1 and m.external_variant_id = $2", [code, varian]);
      if (pemakai && pemakai.id === ada?.id) continue;
      const otomatis = pemakai?.sku === `SCV-${varian}`;
      if (pemakai && !otomatis) throw new Error(`B3.1: ID varian untuk ${p.sku} di toko ${code} sudah dipakai SKU ${pemakai.sku}.`);
      tambah("B3.1", `${map ? "ganti" : "petakan"} varian Scalev ${p.sku} di toko ${code}`, async () => {
        const store = (await idToko(code))!;
        const prod = (await idProduk(p.sku))!;
        // Varian masih dipegang produk otomatis: pindahkan pemetaan beserta data sinkronnya (ditolak basis data bila sudah dirujuk).
        const pindah = otomatis
          ? await maybeOne<{ source: string; synced_at: Date | null; item_type: string | null; jenis: string | null; external_product_id: string | null; external_ref: string | null; external_price: string | null }>(
              tx, "delete from product_map where store_id = $1 and external_variant_id = $2 returning source, synced_at, item_type, jenis, external_product_id, external_ref, external_price::text", [store, varian])
          : null;
        await tx.query(
          `insert into product_map (store_id, product_id, external_variant_id, source, synced_at, item_type, jenis, external_product_id, external_ref, external_price)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           on conflict (store_id, product_id) do update set external_variant_id = excluded.external_variant_id, source = excluded.source, synced_at = excluded.synced_at, missing_at = null,
             item_type = excluded.item_type, jenis = excluded.jenis, external_product_id = excluded.external_product_id, external_ref = excluded.external_ref, external_price = excluded.external_price`,
          [store, prod, varian, pindah?.source ?? "manual", pindah?.synced_at ?? null, pindah?.item_type ?? null, pindah?.jenis ?? null, pindah?.external_product_id ?? null, pindah?.external_ref ?? null, pindah?.external_price ?? null]);
        if (pindah) await tx.query("update order_items set product_id = $3 where store_id = $1 and external_variant_id = $2", [store, varian, prod]);
        await catat("product", p.sku, "aktivasi.product.map", map ? { variant: map.external_variant_id } : null, { variant: varian }, store);
      });
    }
  }

  // ---------- B2.1 akses toko dan B2.4 pembatasan ----------
  const batas = k["B2.4"] === "tidak_ada" ? [] : k["B2.4"];
  for (const o of orang) {
    for (const code of kodeToko) {
      const mau = new Set<string>();
      if (o.toko.includes(code)) {
        const b = batas.filter((x) => x.login === o.login && x.toko === code);
        if (b.length === 0) mau.add("store:");
        for (const x of b) {
          if (x.cakupan === "ditugaskan") mau.add("assigned:");
          else for (const s of x.sku!) mau.add(`product:${s}`);
        }
      }
      const kini = await rows<{ id: string; scope: string; sku: string | null; roles: string[] }>(
        tx,
        `select g.id, g.scope, p.sku, g.roles from access_grants g join stores s on s.id = g.store_id join users u on u.id = g.user_id
           left join products p on p.id = g.product_id where u.login = $1 and s.code = $2`,
        [o.login, code]);
      const roles = peranDiToko(o, code).map((p) => PERAN[p]);
      const ada = new Set(kini.map((g) => `${g.scope}:${g.sku ?? ""}`));
      const baru = [...mau].filter((x) => !ada.has(x));
      const cabut = kini.filter((g) => !mau.has(`${g.scope}:${g.sku ?? ""}`));
      const gantiPeran = mau.size > 0 && kini.some((g) => g.roles.join() !== roles.join());
      if (baru.length === 0 && cabut.length === 0 && !gantiPeran) continue;
      const butir = batas.some((x) => x.login === o.login && x.toko === code) ? "B2.4" : "B2.1";
      const sebut = (x: string) => (x === "store:" ? "seluruh toko" : x === "assigned:" ? "yang ditugaskan" : `produk ${x.slice(8)}`);
      const teks = [
        baru.length ? `beri ${baru.map(sebut).join(", ")}` : "",
        cabut.length ? `cabut ${cabut.map((g) => sebut(`${g.scope}:${g.sku ?? ""}`)).join(", ")}` : "",
        mau.size > 0 ? `peran ${peranDiToko(o, code).join(" + ")}` : "",
      ].filter(Boolean).join("; ");
      tambah(butir, `akses ${o.login} di ${code}: ${teks}`, async () => {
        const uid = (await idUser(o.login))!;
        const store = (await idToko(code))!;
        for (const g of cabut) await tx.query("delete from access_grants where id = $1", [g.id]);
        if (mau.size > 0) await tx.query("update access_grants set roles = $3 where user_id = $1 and store_id = $2", [uid, store, roles]);
        for (const x of baru) {
          const [scope, s] = x.split(":") as [string, string];
          await tx.query("insert into access_grants (user_id, store_id, product_id, scope, granted_by, roles) values ($1, $2, $3, $4, $5, $6)", [uid, store, s ? await idProduk(s) : null, scope, await pelaku(), roles]);
        }
        await catat("permission", uid, "aktivasi.access", { grants: [...ada], roles: [...new Set(kini.flatMap((g) => g.roles))] }, { grants: [...mau], roles: mau.size > 0 ? roles : [] }, store);
      });
    }
  }

  // Empat mata rekonsiliasi Meta berlaku per toko: peringatkan toko yang hanya punya satu orang keuangan/pemilik.
  if (orang.length === 1) catatan.push("B2.2: operator tunggal; rekonsiliasi Meta ditinjau sendiri dengan kode MFA baru dan tercatat di audit.");
  else for (const code of kodeToko) {
    const peninjau = orang.filter((o) => o.toko.includes(code) && peranDiToko(o, code).some((p) => p === "pemilik" || p === "keuangan"));
    if (peninjau.length < 2) catatan.push(`B2.2: toko ${code} hanya punya ${peninjau.length} pengguna keuangan/pemilik; rekonsiliasi Meta toko itu tidak bisa ditinjau orang kedua.`);
  }

  // ---------- B3.2 bundel (layanan produk) ----------
  const produk = createPgStore();
  for (const [sku, isi] of Object.entries(k["B3.2"] === "tidak_ada" ? {} : k["B3.2"])) {
    const code = Object.keys(k["B3.1"].find((p) => p.sku === sku)!.varian_scalev)[0]!;
    const muat = async () => {
      const uuid = await idToko(code);
      return uuid ? produk.listProducts({ code, uuid }) : [];
    };
    const mau = stabil(Object.fromEntries(isi.map((x) => [x.sku, x.jumlah])));
    const metas = await muat();
    const kini = metas.find((m) => m.sku === sku);
    if (kini && stabil(Object.fromEntries(kini.bundle.map((l) => [metas[l.componentIndex]?.sku, l.quantity]))) === mau) continue;
    tambah("B3.2", `atur isi bundel ${sku}: ${isi.map((x) => `${x.jumlah}× ${x.sku}`).join(", ")}`, async () => {
      const now = await muat();
      const m = now.find((x) => x.sku === sku)!;
      const c = await ctx(code);
      const r = await produk.saveProduct(
        { code, uuid: c.storeUuid },
        { ...m, bundle: isi.map((x) => ({ componentIndex: now.find((y) => y.sku === x.sku)!.index, quantity: x.jumlah })) },
        m.revision,
        { id: c.user.id, name: c.user.name },
      );
      if (!r.ok) throw new Error(`B3.2: bundel ${sku} ditolak (${r.reason}).`);
    });
  }

  // ---------- B3.3 HPP (layanan keuangan, berversi) ----------
  const keuangan = createPgFinanceSource();
  for (const [sku, v] of Object.entries(k["B3.3"])) {
    const nilai = v === "0, dikonfirmasi" ? 0 : v;
    const berlaku = await maybeOne<{ unit_cost: string; hari: string }>(
      tx,
      `select c.unit_cost::text, ((c.effective_at at time zone 'Asia/Jakarta')::date)::text as hari from cost_versions c join products p on p.id = c.product_id
        where p.sku = $1 and c.effective_at <= ($2::date)::timestamp at time zone 'Asia/Jakarta' order by c.effective_at desc limit 1`,
      [sku, k.hpp_berlaku_sejak]);
    if (berlaku && toSafeInt(berlaku.unit_cost) === nilai) continue;
    if (berlaku?.hari === k.hpp_berlaku_sejak) throw new Error(`B3.3: ${sku} sudah punya HPP berbeda pada ${k.hpp_berlaku_sejak}. HPP tidak bisa ditimpa; pakai hpp_berlaku_sejak yang lebih baru.`);
    const code = Object.keys(k["B3.1"].find((p) => p.sku === sku)!.varian_scalev)[0]!;
    tambah("B3.3", `HPP ${sku} = ${nilai === 0 ? "0 (dikonfirmasi)" : rp(nilai)} sejak ${k.hpp_berlaku_sejak}`, async () => {
      const r = await keuangan.addCost(await ctx(code), { product_id: (await idProduk(sku))!, effective_on: k.hpp_berlaku_sejak, unit_cost: nilai, zero_confirmed: nilai === 0, reason: ALASAN });
      if (!r.ok) throw new Error(`B3.3: HPP ${sku} ditolak (${r.code}).`);
    });
  }

  // ---------- B1.2–B1.5 rencana bulanan (layanan target) ----------
  const basis: PlanBasis = k["B1.3"] === "penjualan_bersih" ? "net_sales" : k["B1.3"] === "gross_profit" ? "gross_profit" : "paid_revenue";
  for (const code of kodeToko) {
    const uuid = await idToko(code);
    const kini = uuid
      ? await maybeOne<{ version: number; goal: string; spend: string | null; test: string | null; basis: string }>(
          tx,
          `select version, revenue_goal::text as goal, spend_limit::text as spend, test_limit::text as test, basis from monthly_plans
            where store_id = $1 and product_id is null and month = $2::date order by version desc limit 1`,
          [uuid, `${k.bulan_target}-01`])
      : null;
    const goal = k["B1.2"][code]!;
    const spend = k["B1.4"][code]!;
    const test = k["B1.5"][code]!;
    if (kini && toSafeInt(kini.goal) === goal && kini.spend !== null && toSafeInt(kini.spend) === spend && kini.test !== null && toSafeInt(kini.test) === test && kini.basis === basis) continue;
    tambah("B1.2", `target ${code} ${k.bulan_target}: omzet ${rp(goal)} (B1.3 ${k["B1.3"]}), pagu iklan ${rp(spend)} (B1.4), dana tes ${rp(test)} (B1.5)${kini ? `, revisi dari ${rp(toSafeInt(kini.goal))}` : ""}`, async () => {
      const r = await getPlanStore(await ctx(code)).save(
        await ctx(code), k.bulan_target,
        { goal, spendLimit: spend, testLimit: test, basis, reason: ALASAN, expectedVersion: kini?.version ?? 0 },
        new Date().toISOString());
      if (!r.ok) throw new Error(`B1.2: target ${code} ditolak (diubah bersamaan?). Jalankan ulang.`);
    });
  }

  // ---------- B4 retensi dan B5 alarm (pengaturan operasi) ----------
  const setelan = pgSettings(tx);
  const ret = await setelan.get(RETENTION_SETTING_KEY, retentionPolicySchema, PROPOSED_RETENTION);
  const retBaru = retensiDari(k);
  if (ret.decision !== "decided" || stabil(ret.value) !== stabil(retBaru)) {
    const beda = RETENTION_KINDS.map((kind, i) => `B4.${i + 1}=${retBaru[kind]}`).join(", ");
    tambah("B4", `masa simpan (hari): ${beda}`, async () => {
      const s = await setelan.put(RETENTION_SETTING_KEY, retBaru, await pelaku(), new Date());
      await catat("retention", "policy", "retention.policy", { days: ret.value, decision: ret.decision }, { days: retBaru, revision: s.revision });
    });
  }
  const alarm = await setelan.get(ALERT_SETTING_KEY, alertConfigSchema, PROPOSED_ALERT_CONFIG);
  const alarmBaru = alertConfigSchema.parse(konfigurasiAlarm(k, alarm.value));
  if (alarm.decision !== "decided" || stabil(alarm.value) !== stabil(alarmBaru)) {
    tambah("B5", `alarm: kanal ${k["B5.1"].kanal}, tingkat ${alarmBaru.min_severity}, ulang ${alarmBaru.repeat_minutes} mnt, tanda pulih ${alarmBaru.send_recovery ? "ya" : "tidak"}, umur backup ${alarmBaru.backup_max_age_hours} jam`, async () => {
      const s = await setelan.put(ALERT_SETTING_KEY, alarmBaru, await pelaku(), new Date());
      await catat("ops_settings", ALERT_SETTING_KEY, "alerts.config", { channel: alarm.value.channel, decision: alarm.decision }, { channel: s.value.channel, min_severity: s.value.min_severity, revision: s.revision });
    });
  }
  if (k["B5.1"].kanal !== "perekam") catatan.push("B5.1: pengiriman email/Telegram nyata belum tersedia di aplikasi (adaptor terkunci). Alarm tetap hanya tercatat sampai adaptor dibuka.");

  // ---------- butir yang hanya dicatat ----------
  // "usulan" disimpan sebagai angka usulan di formulir, supaya catatan tidak bergantung pada dokumen.
  const usulan: Record<string, unknown> = { "B1.6": 2, "B1.7": { kali_target_cpa: 2 } };
  const dicatat = Object.fromEntries([...DIPAKAI, ...HANYA_DICATAT].map((b) => [b, k[b] === "usulan" ? usulan[b] : k[b]]));
  const lama = await setelan.get(KEPUTUSAN_KEY, z.record(z.string(), z.unknown()), {});
  if (lama.decision !== "decided" || stabil(lama.value) !== stabil(dicatat)) {
    tambah("catatan", `simpan keputusan ${[...DIPAKAI, ...HANYA_DICATAT].join(", ")}`, async () => {
      await setelan.put(KEPUTUSAN_KEY, dicatat, await pelaku(), new Date());
      await catat("ops_settings", KEPUTUSAN_KEY, "aktivasi.catatan", lama.decision === "decided" ? lama.value : null, dicatat);
    });
  }
  catatan.push(`Hanya dicatat, belum mengubah perilaku aplikasi: ${HANYA_DICATAT.join(", ")}.`);

  if (terapkan && langkah.length > 0) {
    for (const l of langkah) {
      try {
        await l.jalankan();
      } catch (e) {
        const pesan = e instanceof Error ? e.message : "galat";
        throw new Error(pesan.startsWith("B") ? pesan : `${l.butir} (${l.teks}): ${pesan}`, { cause: e });
      }
    }
    await catat("ops_settings", "aktivasi", "aktivasi.impor", null, { perubahan: langkah.length, butir: [...new Set(langkah.map((l) => l.butir))] });
  }
  return { perubahan: langkah.map(({ butir, teks }) => ({ butir, teks })), catatan: [...new Set(catatan)] };
}
