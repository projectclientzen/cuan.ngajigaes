// Pencocok kontrak Scalev: memutar sampel (sudah disamarkan) melalui adaptor yang ada (parseEnvelope, normalizeOrderData,
// classifyKind, pemetaan status) dan melaporkan selisihnya. Tidak ada DB, tidak ada jaringan.
import { PayloadInvalidError } from "../../../src/server/scalev/errors";
import {
  classifyKind, normalizeOrderData, parseEnvelope, PAYMENT_STATUS, ORDER_STATUS, ROW_STATUS, REFUND_STATUS,
} from "../../../src/server/scalev/payload";
import { signatureScheme } from "../../../src/server/scalev/signature";
import { isObj, jenisSampel, type Sampel } from "./format";
import { Pencatat, type Kriteria, type Laporan } from "./laporan";

type Tipe = "teks" | "angka" | "rupiah" | "waktu" | "objek" | "larik";
interface Bidang {
  jalur: string;
  tipe: Tipe;
  /** wajib = tanpa ini adaptor menolak atau hasilnya tak bermakna untuk event itu */
  wajib?: boolean;
}

const BIDANG_ORDER: Bidang[] = [
  { jalur: "order_id", tipe: "teks", wajib: true },
  { jalur: "created_at", tipe: "waktu" },
  { jalur: "updated_at", tipe: "waktu" },
  { jalur: "order_status", tipe: "teks" },
  { jalur: "payment_status", tipe: "teks" },
  { jalur: "paid_at", tipe: "waktu" },
  { jalur: "settled_at", tipe: "waktu" },
  { jalur: "goods_net", tipe: "rupiah" },
  { jalur: "invoice_total", tipe: "rupiah" },
  { jalur: "pay_ref", tipe: "teks" },
  { jalur: "customer", tipe: "objek" },
  { jalur: "customer.id", tipe: "teks" },
  { jalur: "customer.name", tipe: "teks" },
  { jalur: "items", tipe: "larik" },
  { jalur: "payment", tipe: "objek" },
  { jalur: "payment.id", tipe: "teks" },
  { jalur: "payment.amount", tipe: "rupiah" },
  { jalur: "payment.status", tipe: "teks" },
  { jalur: "payment.method", tipe: "teks" },
  { jalur: "payment.paid_at", tipe: "waktu" },
  { jalur: "payment.settled_at", tipe: "waktu" },
  { jalur: "refund", tipe: "objek" },
  { jalur: "refund.id", tipe: "teks" },
  { jalur: "refund.amount", tipe: "rupiah" },
  { jalur: "refund.status", tipe: "teks" },
  { jalur: "refund.confirmed_at", tipe: "waktu" },
  { jalur: "refund.evidence", tipe: "teks" },
  { jalur: "refund.payment_id", tipe: "teks" },
  { jalur: "refund.lines", tipe: "larik" },
];
const BIDANG_ITEM: Bidang[] = [
  { jalur: "line_id", tipe: "teks", wajib: true },
  { jalur: "variant_id", tipe: "teks" },
  { jalur: "quantity", tipe: "angka", wajib: true },
  { jalur: "net", tipe: "rupiah", wajib: true },
];
const BIDANG_BARIS_REFUND: Bidang[] = [
  { jalur: "line_id", tipe: "teks", wajib: true },
  { jalur: "amount", tipe: "rupiah", wajib: true },
];
const BIDANG_ENVELOPE: Bidang[] = [
  { jalur: "event", tipe: "teks", wajib: true },
  { jalur: "unique_id", tipe: "teks", wajib: true },
  { jalur: "created_at", tipe: "waktu", wajib: true },
  { jalur: "data", tipe: "objek", wajib: true },
];
const BIDANG_DAFTAR: Bidang[] = [
  { jalur: "order_id", tipe: "teks", wajib: true },
  // Kontrak NYATA (diverifikasi 2026-12-19): daftar order memakai `last_updated_at`, bukan `updated_at`.
  // `updated_at` tetap diterima sebagai cadangan bila Scalev mengubahnya.
  { jalur: "last_updated_at", tipe: "waktu", wajib: true },
  { jalur: "updated_at", tipe: "waktu" },
  { jalur: "payment_status", tipe: "teks" },
];

/** Bidang yang wajib per kelas event (di atas bidang dasar order_id). */
const WAJIB_PER_EVENT: Record<string, string[]> = {
  "order.created": ["items", "goods_net", "created_at"],
  "order.updated": [],
  "order.status_changed": ["order_status"],
  "order.payment_status_changed": ["payment_status"],
  "order.deleted": [],
  "payment.received": ["payment"],
  "payment.failed": [],
  "order.refunded": ["refund", "refund.id", "refund.amount", "refund.status"],
  "refund.confirmed": ["refund", "refund.id", "refund.amount", "refund.status", "refund.confirmed_at"],
};

const ambil = (o: unknown, jalur: string): unknown => {
  let c: unknown = o;
  for (const k of jalur.split(".")) {
    if (!isObj(c)) return undefined;
    c = c[k];
  }
  return c;
};
const ada = (v: unknown) => v !== undefined && v !== null && v !== "";

const RE_ZONA = /(Z|[+-]\d{2}:?\d{2})$/i;
const RE_RUPIAH_STR = /^\d+(\.0+)?$/;

function jenisNilai(v: unknown): string {
  if (v === null) return "null";
  if (Array.isArray(v)) return "larik";
  return typeof v === "object" ? "objek" : typeof v;
}

interface Konteks {
  p: Pencatat;
  berkas: string;
  offset: Set<string>;
  petaStatus: Map<string, Set<string>>;
}

function periksaBidang(k: Konteks, data: unknown, daftar: Bidang[], awalan: string, wajibExtra: string[] = []): void {
  for (const b of daftar) {
    const v = ambil(data, b.jalur);
    const nama = awalan + b.jalur;
    const wajib = b.wajib || wajibExtra.includes(b.jalur);
    if (!ada(v)) {
      if (wajib) k.p.gagal("BIDANG_HILANG", k.berkas, `bidang wajib ${nama} tidak ada`);
      continue;
    }
    switch (b.tipe) {
      case "teks":
        if (typeof v === "number") k.p.info("TIPE_BEDA", k.berkas, `${nama}: angka, adaptor mengubahnya menjadi teks`);
        else if (typeof v !== "string") k.p.gagal("TIPE_BEDA", k.berkas, `${nama}: jenis ${jenisNilai(v)}, diharapkan teks`);
        break;
      case "angka":
        if (typeof v === "string" && /^\d+$/.test(v)) k.p.info("TIPE_BEDA", k.berkas, `${nama}: teks berisi angka, adaptor mengubahnya`);
        else if (typeof v !== "number") k.p.gagal("TIPE_BEDA", k.berkas, `${nama}: jenis ${jenisNilai(v)}, diharapkan bilangan bulat`);
        else if (!Number.isInteger(v) || v <= 0) k.p.gagal("TIPE_BEDA", k.berkas, `${nama}: bukan bilangan bulat positif`);
        break;
      case "rupiah":
        if (typeof v === "number") {
          if (!Number.isInteger(v)) k.p.gagal("UANG_PECAHAN", k.berkas, `${nama}: bernilai pecahan; adaptor hanya menerima rupiah bulat (kemungkinan satuan lain atau sen)`);
          else if (v < 0) k.p.gagal("UANG_NEGATIF", k.berkas, `${nama}: negatif`);
          else if (!Number.isSafeInteger(v)) k.p.gagal("UANG_BESAR", k.berkas, `${nama}: di luar rentang bilangan bulat aman`);
        } else if (typeof v === "string") {
          if (/^\d{1,3}\.0{3}$/.test(v.trim())) k.p.gagal("UANG_AMBIGU", k.berkas, `${nama}: teks "n.000" bisa berarti ribuan gaya Indonesia (n x 1000), tetapi adaptor membacanya sebagai n. Pastikan format uang Scalev lalu ubah adaptor`);
          else if (!RE_RUPIAH_STR.test(v.trim())) k.p.gagal("UANG_PECAHAN", k.berkas, `${nama}: teks bukan rupiah bulat`);
          else k.p.info("TIPE_BEDA", k.berkas, `${nama}: uang berupa teks desimal, diterima`);
        } else k.p.gagal("TIPE_BEDA", k.berkas, `${nama}: jenis ${jenisNilai(v)}, diharapkan angka rupiah`);
        break;
      case "waktu": {
        if (typeof v !== "string") {
          k.p.gagal("WAKTU_FORMAT", k.berkas, `${nama}: ${jenisNilai(v)} (epoch atau angka tidak didukung; adaptor butuh ISO-8601 dengan zona)`);
          break;
        }
        const t = v.trim();
        const m = RE_ZONA.exec(t);
        if (!m) k.p.gagal("WAKTU_TANPA_ZONA", k.berkas, `${nama}: tidak ada zona waktu; adaptor menolak dan tidak menebak`);
        else if (Number.isNaN(new Date(t).getTime())) k.p.gagal("WAKTU_FORMAT", k.berkas, `${nama}: tidak dapat dibaca sebagai waktu`);
        else k.offset.add(m[1]!.toUpperCase());
        break;
      }
      case "objek":
        if (!isObj(v)) k.p.gagal("TIPE_BEDA", k.berkas, `${nama}: jenis ${jenisNilai(v)}, diharapkan objek`);
        break;
      case "larik":
        if (!Array.isArray(v)) k.p.gagal("TIPE_BEDA", k.berkas, `${nama}: jenis ${jenisNilai(v)}, diharapkan larik`);
        break;
    }
  }
}

function periksaStatus(k: Konteks, data: unknown, awalan = ""): void {
  // Semua status tak dikenal kini DITANDAI, bukan diam-diam jadi pending:
  //  - payment_status/order_status → "unknown" (order ditahan, saran tidak keluar)
  //  - payment.status/refund.status → adaptor menolak (PayloadInvalidError → karantina)
  const aturan: { jalur: string; peta: Record<string, string>; karantina: boolean }[] = [
    { jalur: "payment_status", peta: PAYMENT_STATUS, karantina: false },
    { jalur: "order_status", peta: ORDER_STATUS, karantina: false },
    { jalur: "payment.status", peta: ROW_STATUS, karantina: true },
    { jalur: "refund.status", peta: REFUND_STATUS, karantina: true },
  ];
  for (const a of aturan) {
    const v = ambil(data, a.jalur);
    if (!ada(v)) continue;
    const s = String(v).toLowerCase();
    let set = k.petaStatus.get(awalan + a.jalur);
    if (!set) k.petaStatus.set(awalan + a.jalur, (set = new Set()));
    set.add(s);
    if (!(s in a.peta)) {
      k.p.gagal(
        "STATUS_TAK_DIKENAL",
        k.berkas,
        a.karantina
          ? `${awalan}${a.jalur}="${s}" tidak ada di pemetaan; adaptor menolak payload (karantina), bukan memetakan ke "pending"`
          : `${awalan}${a.jalur}="${s}" tidak ada di pemetaan; adaptor menjadikannya "unknown" dan menahan saran`,
      );
    }
  }
}

function periksaMataUang(k: Konteks, data: unknown): void {
  const walk = (o: unknown, j: string) => {
    if (Array.isArray(o)) o.forEach((x, i) => walk(x, `${j}[${i}]`));
    else if (isObj(o)) {
      for (const [key, v] of Object.entries(o)) {
        if (/^(currency|mata_uang)$/i.test(key) && typeof v === "string" && v.toUpperCase() !== "IDR") k.p.gagal("MATA_UANG", k.berkas, `${j ? j + "." : ""}${key}="${v}" bukan IDR; model uang saat ini rupiah bulat`);
        walk(v, j ? `${j}.${key}` : key);
      }
    }
  };
  walk(data, "");
}

const DIKENAL = new Set([
  ...BIDANG_ORDER.map((b) => b.jalur),
]);
function bidangTakDikonsumsi(data: unknown): string[] {
  const out: string[] = [];
  const walk = (o: unknown, jalur: string, pakaiItem: "item" | "refund_baris" | null) => {
    if (!isObj(o)) return;
    for (const [k, v] of Object.entries(o)) {
      const j = jalur ? `${jalur}.${k}` : k;
      if (pakaiItem === "item") {
        if (!BIDANG_ITEM.some((b) => b.jalur === k)) out.push(`items[].${k}`);
        continue;
      }
      if (pakaiItem === "refund_baris") {
        if (!BIDANG_BARIS_REFUND.some((b) => b.jalur === k)) out.push(`refund.lines[].${k}`);
        continue;
      }
      if (j === "items" && Array.isArray(v)) { v.forEach((x) => walk(x, "", "item")); continue; }
      if (j === "refund.lines" && Array.isArray(v)) { v.forEach((x) => walk(x, "", "refund_baris")); continue; }
      if (!DIKENAL.has(j)) {
        // objek induk dikenal tetapi bidang di dalamnya tidak
        out.push(j);
        continue;
      }
      if (isObj(v)) walk(v, j, null);
    }
  };
  walk(data, "", null);
  return out;
}

export interface OpsiScalev {
  env?: Record<string, string | undefined>;
}

export function cocokkanScalev(sampelList: Sampel[], opsi: OpsiScalev = {}): Laporan {
  const p = new Pencatat();
  const offset = new Set<string>();
  const petaStatus = new Map<string, Set<string>>();
  const taktahu = new Map<string, number>();
  const idEvent = new Map<string, { berkas: string; isi: string }[]>();
  const peristiwaOrder = new Map<string, { kind: string; berkas: string; at: number | null; paymentStatus: string | null; paidAt: number | null; settledAt: number | null; goodsNet: number | null; invoiceTotal: number | null }[]>();
  const kelas = new Set<string>();
  const apiOrder = new Map<string, { berkas: string; paymentStatus: string | null; goodsNet: number | null; invoiceTotal: number | null }>();
  let webhook = 0, apiOrderN = 0, apiListN = 0, daftarKursor = false, daftarWaktu = true;
  let sigDiperiksa = 0, sigOk = 0;
  const idToko = new Set<string>();
  const utm = new Set<string>();
  const sintetis = sampelList.some((s) => s.meta.sintetis === true);
  const skema = signatureScheme(opsi.env ?? {});

  for (const s of sampelList) {
    const k: Konteks = { p, berkas: s.berkas, offset, petaStatus };
    const jenis = jenisSampel("scalev", s);
    if (!jenis) { p.gagal("JENIS_TAK_DIKENAL", s.berkas, "bentuk berkas tidak dikenali sebagai webhook, order API atau daftar order API"); continue; }
    if (jenis !== "webhook" && jenis !== "api_order" && jenis !== "api_list") { p.gagal("JENIS_TAK_DIKENAL", s.berkas, `jenis ${jenis} bukan jenis Scalev`); continue; }

    if (jenis === "webhook") {
      webhook++;
      const b = s.body;
      periksaBidang(k, b, BIDANG_ENVELOPE, "");
      let env;
      try { env = parseEnvelope(b); } catch (e) { p.gagal("AMPLOP_DITOLAK", s.berkas, e instanceof PayloadInvalidError ? e.message : "amplop ditolak adaptor"); continue; }
      const kls = classifyKind(env.kind);
      kelas.add(env.kind);
      const daftar = idEvent.get(env.uniqueId) ?? [];
      daftar.push({ berkas: s.berkas, isi: JSON.stringify(b) });
      idEvent.set(env.uniqueId, daftar);
      if (kls === "ignored_other") {
        taktahu.set(env.kind, (taktahu.get(env.kind) ?? 0) + 1);
        p.peringatan("EVENT_TAK_DIPROSES", s.berkas, `event "${env.kind}" dikenali amplopnya tetapi tidak diproses adaptor (tidak menambah omzet). Pastikan memang bukan event uang`);
        continue;
      }
      if (kls === "ignored_checkout") { p.info("EVENT_CHECKOUT", s.berkas, `event "${env.kind}" diabaikan sengaja (fitur checkout_intent menunggu bukti event)`); continue; }
      const wajib = WAJIB_PER_EVENT[env.kind] ?? [];
      periksaBidang(k, env.data, BIDANG_ORDER, "data.", wajib);
      if (Array.isArray(env.data.items)) env.data.items.forEach((it, i) => periksaBidang(k, it, BIDANG_ITEM, `data.items[${i}].`));
      if (isObj(env.data.refund) && Array.isArray(env.data.refund.lines)) env.data.refund.lines.forEach((it, i) => periksaBidang(k, it, BIDANG_BARIS_REFUND, `data.refund.lines[${i}].`));
      periksaStatus(k, env.data, "data.");
      periksaMataUang(k, env.data);
      for (const x of bidangTakDikonsumsi(env.data)) p.info("BIDANG_TAMBAHAN", s.berkas, `data.${x} ada di payload tetapi tidak dibaca adaptor`);
      try {
        const snap = normalizeOrderData(env.data, { kind: env.kind, occurredAt: env.occurredAt });
        const arr = peristiwaOrder.get(snap.externalId) ?? [];
        arr.push({
          kind: env.kind, berkas: s.berkas, at: env.occurredAt?.getTime() ?? null, paymentStatus: snap.paymentStatus,
          paidAt: snap.paidAt?.getTime() ?? null, settledAt: snap.settledAt?.getTime() ?? null, goodsNet: snap.goodsNet, invoiceTotal: snap.invoiceTotal,
        });
        peristiwaOrder.set(snap.externalId, arr);
        if (snap.paymentStatus === "paid" && !snap.paidAt) p.gagal("PAID_TANPA_WAKTU", s.berkas, "status paid tetapi tidak ada paid_at yang dapat dibaca (adaptor memakai waktu event bila payment.received)");
        if (snap.paymentStatus === "settled" && !snap.settledAt) p.gagal("SETTLED_TANPA_WAKTU", s.berkas, "status settled tetapi tidak ada settled_at");
        if (snap.paymentStatus === "unknown" || snap.orderStatus === "unknown") p.gagal("STATUS_UNKNOWN", s.berkas, "hasil normalisasi berstatus unknown; order ditahan sampai pemetaan ditambah");
      } catch (e) {
        p.gagal("DATA_DITOLAK", s.berkas, e instanceof PayloadInvalidError ? e.message : "data order ditolak adaptor");
      }
      for (const key of Object.keys(isObj(env.data) ? env.data : {})) if (/store|toko|shop|merchant/i.test(key)) idToko.add(key);
      const cariUtm = (o: unknown, j: string) => {
        if (!isObj(o)) return;
        for (const [key, v] of Object.entries(o)) {
          if (/utm|fbclid|click|campaign|referr?er|source/i.test(key)) utm.add(j ? `${j}.${key}` : key);
          if (isObj(v) && j.split(".").length < 3) cariUtm(v, j ? `${j}.${key}` : key);
        }
      };
      cariUtm(env.data, "data");
      const h = s.meta.headers;
      if (h) {
        sigDiperiksa++;
        const nilai = Object.entries(h).find(([n]) => n.toLowerCase() === skema.header)?.[1];
        if (nilai === undefined) {
          p.gagal("TANDA_TANGAN_HEADER", s.berkas, `header ${skema.header} tidak ada. Header yang ada: ${Object.keys(h).join(", ") || "(kosong)"}. Skema asumsi mungkin salah (ubah NG_SCALEV_SIG_HEADER)`);
        } else {
          const v = String(nilai).trim();
          const badan = skema.prefix && v.startsWith(skema.prefix) ? v.slice(skema.prefix.length) : v;
          if (skema.prefix && !v.startsWith(skema.prefix)) p.gagal("TANDA_TANGAN_AWALAN", s.berkas, `nilai header tidak berawalan "${skema.prefix}"`);
          else if (skema.encoding === "base64" ? !/^[A-Za-z0-9+/]{43}=$/.test(badan) : !/^[0-9a-f]{64}$/i.test(badan)) p.gagal("TANDA_TANGAN_BENTUK", s.berkas, `bentuk nilai header tidak cocok HMAC-SHA256 ${skema.encoding} (panjang ${badan.length}); cek NG_SCALEV_SIG_ENCODING/PREFIX`);
          else sigOk++;
        }
      }
    } else if (jenis === "api_order") {
      apiOrderN++;
      const body = s.body;
      // Kontrak NYATA (diverifikasi 2026-12-19): GET /v3/orders/{id} mengembalikan order di ROOT,
      // tanpa amplop `data`. Klien baca menerima keduanya, jadi sampel root tidak dianggap gagal.
      const berbungkus = isObj(body) && isObj(body.data);
      const data = berbungkus ? (body as { data: unknown }).data : isObj(body) ? body : null;
      if (!isObj(data)) { p.gagal("API_BENTUK", s.berkas, "respons order bukan objek"); continue; }
      if (!berbungkus) p.info("API_TANPA_AMPLOP", s.berkas, 'order dikembalikan di root tanpa "data" — ini kontrak nyata (klien baca sudah menanganinya)');
      periksaBidang(k, data, BIDANG_ORDER, "data.");
      periksaStatus(k, data, "data.");
      periksaMataUang(k, data);
      for (const x of bidangTakDikonsumsi(data)) p.info("BIDANG_TAMBAHAN", s.berkas, `data.${x} ada di payload tetapi tidak dibaca adaptor`);
      try {
        const snap = normalizeOrderData(data);
        apiOrder.set(snap.externalId, { berkas: s.berkas, paymentStatus: snap.paymentStatus, goodsNet: snap.goodsNet, invoiceTotal: snap.invoiceTotal });
        if (!snap.updatedAt) p.peringatan("API_UPDATED_AT", s.berkas, "updated_at tidak ada; rekonsiliasi tidak bisa mengurutkan versi order");
      } catch (e) { p.gagal("DATA_DITOLAK", s.berkas, e instanceof PayloadInvalidError ? e.message : "data order ditolak adaptor"); }
    } else {
      apiListN++;
      const body = s.body;
      if (!isObj(body) || !Array.isArray(body.data)) { p.gagal("API_BENTUK", s.berkas, 'daftar order harus { "data": [ ... ], "next_cursor": ... }'); continue; }
      if (!("next_cursor" in body)) { p.gagal("API_KURSOR", s.berkas, "next_cursor tidak ada; adaptor selalu menganggap daftar habis (rekonsiliasi akan melewatkan halaman berikutnya)"); }
      else {
        daftarKursor = true;
        if (body.next_cursor !== null && typeof body.next_cursor !== "string") p.gagal("API_KURSOR", s.berkas, `next_cursor berjenis ${jenisNilai(body.next_cursor)}, diharapkan teks atau null`);
      }
      body.data.forEach((row, i) => {
        periksaBidang(k, row, BIDANG_DAFTAR, `data[${i}].`);
        const t = ambil(row, "last_updated_at") ?? ambil(row, "updated_at");
        if (typeof t !== "string" || !RE_ZONA.test(t) || Number.isNaN(new Date(t).getTime())) daftarWaktu = false;
        for (const x of Object.keys(isObj(row) ? row : {})) if (!BIDANG_DAFTAR.some((b) => b.jalur === x)) p.info("BIDANG_TAMBAHAN", s.berkas, `data[].${x} ada di daftar tetapi tidak dibaca adaptor`);
      });
      if (!body.data.length) p.peringatan("API_KOSONG", s.berkas, "daftar kosong; tidak ada yang dicocokkan");
    }
  }

  // Lintas sampel: unique_id ganda, nilai webhook vs API, urutan paid -> settled
  let duplikatSama = 0, duplikatBeda = 0;
  for (const [id, daftar] of idEvent) {
    if (daftar.length < 2) continue;
    const sama = daftar.every((d) => d.isi === daftar[0]!.isi);
    if (sama) { duplikatSama++; p.info("UNIQUE_ID_GANDA", daftar[0]!.berkas, `unique_id yang sama muncul di ${daftar.length} berkas dengan isi identik (kiriman ulang; ini bukti retry memakai ID tetap)`); }
    else { duplikatBeda++; p.gagal("UNIQUE_ID_BEDA_ISI", daftar.map((d) => d.berkas).join(", "), `satu unique_id memuat isi berbeda (${id.length} karakter); unique_id tidak aman dipakai sebagai kunci dedup`); }
  }
  let pasanganPaidSettled = 0, pasanganRusak = 0;
  for (const [, ev] of peristiwaOrder) {
    const paid = ev.find((e) => e.paymentStatus === "paid");
    const settled = ev.find((e) => e.paymentStatus === "settled");
    if (paid && settled) {
      const a = paid.paidAt ?? paid.at, b = settled.settledAt ?? settled.at;
      if (a !== null && b !== null && a > b) { pasanganRusak++; p.gagal("URUTAN_WAKTU", `${paid.berkas}, ${settled.berkas}`, "waktu paid lebih lambat dari settled untuk satu order"); }
      else pasanganPaidSettled++;
    }
  }
  for (const [id, a] of apiOrder) {
    const w = peristiwaOrder.get(id);
    if (!w) continue;
    const terakhir = [...w].reverse().find((e) => e.goodsNet !== null || e.invoiceTotal !== null);
    if (terakhir && a.goodsNet !== null && terakhir.goodsNet !== null && a.goodsNet !== terakhir.goodsNet) p.gagal("WEBHOOK_API_BEDA", `${terakhir.berkas}, ${a.berkas}`, "goods_net webhook dan API berbeda untuk order yang sama (rekonsiliasi akan menimpa nilai)");
    if (terakhir && a.invoiceTotal !== null && terakhir.invoiceTotal !== null && a.invoiceTotal !== terakhir.invoiceTotal) p.gagal("WEBHOOK_API_BEDA", `${terakhir.berkas}, ${a.berkas}`, "invoice_total webhook dan API berbeda untuk order yang sama");
  }
  if (offset.size > 1) p.peringatan("OFFSET_CAMPUR", "(semua)", `lebih dari satu zona waktu terlihat: ${[...offset].sort().join(", ")}. Penyimpanan UTC sudah benar bila zona selalu ada, tetapi tanggal bisnis WIB perlu dicek di batas tengah malam`);
  else if (offset.size === 1) p.info("OFFSET", "(semua)", `zona waktu yang terlihat: ${[...offset][0]}`);
  for (const [jalur, set] of petaStatus) p.info("STATUS_TERLIHAT", "(semua)", `${jalur}: ${[...set].sort().join(", ")}`);
  if (webhook) p.info("UTM", "(semua)", utm.size ? `bidang UTM/klik yang terlihat: ${[...utm].sort().join(", ")} (belum dibaca adaptor; dipakai atribusi H07/Fase 5)` : "tidak ada bidang UTM atau waktu klik di payload webhook sampel; Rencana Aktivasi Fase 0 butuh ini untuk atribusi, tanyakan ke Scalev");
  if (idToko.size) p.info("IDENTITAS_TOKO", "(semua)", `payload memuat bidang bertema toko (${[...idToko].join(", ")}); adaptor memetakan toko lewat URL koneksi, bukan isi payload. Pastikan keduanya konsisten`);

  const kriteria: Kriteria[] = [];
  const gagalK = (awalan: string[]) => p.temuan.some((t) => t.tingkat === "gagal" && awalan.some((a) => t.kode.startsWith(a)));
  const wh = webhook;
  kriteria.push(
    wh === 0
      ? { id: "S1", uji: "U01", nama: "Amplop dan event order terbaca", status: "belum_terbukti", dasar: "tidak ada sampel webhook" }
      : gagalK(["AMPLOP", "BIDANG", "TIPE", "DATA_DITOLAK", "STATUS", "UANG", "WAKTU", "MATA_UANG", "PAID_", "SETTLED_"])
        ? { id: "S1", uji: "U01", nama: "Amplop dan event order terbaca", status: "gagal", dasar: "ada selisih bidang, tipe, status, uang atau waktu (lihat GAGAL)" }
        : { id: "S1", uji: "U01", nama: "Amplop dan event order terbaca", status: "lulus", dasar: `${wh} webhook terbaca adaptor tanpa selisih; event terlihat: ${[...kelas].sort().join(", ")}` },
    pasanganRusak
      ? { id: "S2", uji: "U01", nama: "Urutan paid lalu settled", status: "gagal", dasar: "waktu paid setelah settled pada satu order" }
      : pasanganPaidSettled
        ? { id: "S2", uji: "U01", nama: "Urutan paid lalu settled", status: "lulus", dasar: `${pasanganPaidSettled} order punya event paid dan settled dengan waktu berurutan (penanganan urutan terbalik sudah diuji lokal)` }
        : { id: "S2", uji: "U01", nama: "Urutan paid lalu settled", status: "belum_terbukti", dasar: "belum ada order dengan event paid dan settled sekaligus; ekspor satu order yang melewati kedua status" },
    duplikatBeda
      ? { id: "S3", uji: "U01", nama: "Event ganda memakai unique_id sama", status: "gagal", dasar: "unique_id sama berisi payload berbeda" }
      : duplikatSama
        ? { id: "S3", uji: "U01", nama: "Event ganda memakai unique_id sama", status: "lulus", dasar: `${duplikatSama} unique_id muncul ulang dengan isi identik` }
        : { id: "S3", uji: "U01", nama: "Event ganda memakai unique_id sama", status: "belum_terbukti", dasar: "tidak ada kiriman ulang dalam sampel; minta Scalev mengirim ulang satu event (atau bukti kebijakan retry) dan sertakan keduanya" },
    taktahu.size
      ? { id: "S4", uji: "U15", nama: "Semua kelas event terproses (tanpa kebocoran antartoko)", status: "belum_terbukti", dasar: `event tak diproses: ${[...taktahu.keys()].join(", ")}. Konfirmasi dengan Scalev bahwa itu bukan event uang (mis. order.epayment_created memang tidak menambah omzet)` }
      : wh
        ? { id: "S4", uji: "U15", nama: "Semua kelas event terproses (tanpa kebocoran antartoko)", status: "lulus", dasar: `semua event sampel termasuk kelas yang diproses. Beban 100 event dalam 10 detik dan isolasi toko dibuktikan lokal (npm run scalev:replay, uji integrasi) dan diulang saat staging` }
        : { id: "S4", uji: "U15", nama: "Semua kelas event terproses (tanpa kebocoran antartoko)", status: "belum_terbukti", dasar: "tidak ada sampel webhook" },
    apiListN && daftarKursor && daftarWaktu && !gagalK(["API_"])
      ? { id: "S5", uji: "U16", nama: "Daftar order API dapat menyusul setelah putus", status: "lulus", dasar: "daftar memuat order_id, updated_at ber-zona dan next_cursor" }
      : { id: "S5", uji: "U16", nama: "Daftar order API dapat menyusul setelah putus", status: apiListN ? "gagal" : "belum_terbukti", dasar: apiListN ? "daftar order tidak memenuhi bentuk yang dibaca klien (lihat GAGAL)" : "tidak ada sampel daftar order API (jenis api_list)" },
    apiOrderN && !gagalK(["API_", "DATA_DITOLAK", "WEBHOOK_API"])
      ? { id: "S6", uji: "U17", nama: "Event terlewat dapat dipulihkan dari API", status: "lulus", dasar: `${apiOrderN} respons order API terbaca adaptor${apiOrder.size && [...apiOrder.keys()].some((id) => peristiwaOrder.has(id)) ? "; nilainya cocok dengan webhook untuk order yang sama" : "; belum ada order yang sama dengan sampel webhook untuk dibandingkan"}` }
      : { id: "S6", uji: "U17", nama: "Event terlewat dapat dipulihkan dari API", status: apiOrderN ? "gagal" : "belum_terbukti", dasar: apiOrderN ? "respons order API ditolak atau berbeda dari webhook (lihat GAGAL)" : "tidak ada sampel order API (jenis api_order)" },
    sigDiperiksa === 0
      ? { id: "S7", uji: "U01", nama: "Bentuk tanda tangan webhook", status: "belum_terbukti", dasar: "tidak ada header di _meta.headers; sertakan header tanda tangan satu webhook" }
      : sigOk === sigDiperiksa
        ? { id: "S7", uji: "U01", nama: "Bentuk tanda tangan webhook", status: "lulus", dasar: `${sigOk}/${sigDiperiksa} header ${skema.header} berbentuk HMAC-SHA256 ${skema.encoding}. Hanya bentuk; nilai tidak bisa diverifikasi dari sampel tersamar` }
        : { id: "S7", uji: "U01", nama: "Bentuk tanda tangan webhook", status: "gagal", dasar: `${sigDiperiksa - sigOk} dari ${sigDiperiksa} header tidak cocok skema` },
  );
  const catatan = [
    "Alat ini hanya membaca berkas lokal. Tidak ada panggilan ke Scalev atau jaringan mana pun.",
    "Tanda tangan hanya diperiksa bentuknya. Verifikasi nilai butuh isi mentah persis (byte) dan rahasia asli; lakukan di mesin pemilik satu kali pada satu event, jangan lewat alat ini.",
  ];
  if (sintetis) catatan.push("Sampel bertanda sintetis ikut dibaca: hasilnya latihan alat, bukan bukti Fase 0.");
  return { sumber: "scalev", jumlahBerkas: sampelList.length, sintetis, temuan: p.temuan, kriteria, catatan };
}
