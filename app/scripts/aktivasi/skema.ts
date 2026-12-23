// Berkas keputusan B1–B5: bentuk, validasi per butir dan pesan galat. Murni (tanpa basis data).
// Nilai isian tidak pernah diulang di pesan galat, supaya data sensitif yang salah tempel tidak masuk log.
import { parseDocument } from "yaml";
import { z } from "zod";
import { STORE_ID_RE } from "../../src/server/scalev/read-client";
import { alertConfigSchema, PROPOSED_ALERT_CONFIG } from "../../src/domain/alerts";
import { PROPOSED_RETENTION, RETENTION_KINDS, RETENTION_SPECS, type RetentionDays } from "../../src/domain/retention";

export const PERAN = { pemilik: "owner", marketing: "marketing", cs: "cs", keuangan: "finance", pengamat: "viewer" } as const;
export type Peran = keyof typeof PERAN;

const kode = z.string().regex(/^[a-z0-9][a-z0-9-]{1,62}$/, "kode toko: huruf kecil, angka dan tanda hubung");
const login = z
  .string()
  .max(120)
  .regex(/^(?:[a-z0-9][a-z0-9._-]{2,39}|[a-z0-9][a-z0-9._+-]{0,63}@[a-z0-9-]+(?:\.[a-z0-9-]+)+)$/, "login: 3–40 karakter huruf kecil, angka, titik atau hubung, atau alamat email huruf kecil (bukan nomor HP)");
const sku = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{1,39}$/, "SKU: 2–40 karakter huruf, angka, titik atau hubung");
const rupiah = (min = 0) => z.number("isi angka rupiah tanpa titik atau Rp").int("harus bilangan bulat").min(min, `minimal ${min}`).max(999_999_999_999, "terlalu besar");
const teks = z.string().trim().min(3, "tulis minimal 3 karakter").max(500, "maksimal 500 karakter");
const bulat = (min: number, max: number) => z.number("isi angka").int("harus bilangan bulat").min(min, `minimal ${min}`).max(max, `maksimal ${max}`);
const atauUsulan = <T extends z.ZodType>(s: T) => z.union([z.literal("usulan"), s]);
const perToko = <T extends z.ZodType>(s: T) => z.record(kode, s);

const daftarPeran = z.array(z.enum(Object.keys(PERAN) as [Peran, ...Peran[]], "peran: pemilik, marketing, cs, keuangan atau pengamat")).min(1);

const retensi = Object.fromEntries(
  RETENTION_KINDS.map((k, i) => [`B4.${i + 1}`, atauUsulan(bulat(RETENTION_SPECS[k].min_days, 3650))]),
);

export const BUTIR = {
  "B1.1": z.array(z.strictObject({ kode, nama: z.string().trim().min(1).max(80), id_scalev: z.string("tulis dalam tanda kutip").max(64).regex(STORE_ID_RE, "ID toko Scalev asli: angka atau store_xxx").optional() })).min(1),
  "B1.2": perToko(rupiah(100_000)),
  "B1.3": z.enum(["omzet_paid", "penjualan_bersih", "gross_profit"], "pilih omzet_paid, penjualan_bersih atau gross_profit"),
  "B1.4": perToko(rupiah()),
  "B1.5": perToko(rupiah()),
  "B1.6": atauUsulan(bulat(1, 50)),
  "B1.7": atauUsulan(z.union([z.strictObject({ kali_target_cpa: bulat(1, 20) }), z.strictObject({ rupiah: rupiah(1) })], "isi {kali_target_cpa: N} atau {rupiah: N}")),
  "B1.8": z.record(sku, z.union([rupiah(1), z.literal("hitung_dari_margin")], "isi angka rupiah atau hitung_dari_margin")),
  "B2.1": z.array(
    z.strictObject({
      login,
      nama: z.string().trim().min(1).max(80),
      inisial: z.string().trim().min(1).max(4),
      peran: daftarPeran,
      toko: z.array(kode).min(1),
      /** Peran khusus di satu toko; toko yang tidak disebut memakai `peran`. */
      peran_toko: z.record(kode, daftarPeran).optional(),
    }),
  ).min(1),
  "B2.2": login,
  "B2.3": login,
  "B2.4": z.union(
    [z.literal("tidak_ada"), z.array(z.strictObject({ login, toko: kode, cakupan: z.enum(["produk", "ditugaskan"]), sku: z.array(sku).min(1).optional() })).min(1)],
    "isi tidak_ada atau daftar {login, toko, cakupan: produk|ditugaskan, sku}",
  ),
  "B2.5": z.literal("setuju", "MFA wajib untuk pemilik dan keuangan: isi setuju"),
  "B3.1": z.array(z.strictObject({ sku, nama: z.string().trim().min(1).max(120), harga: rupiah(), varian_scalev: z.record(kode, z.string().min(1).max(64)) })).min(1),
  "B3.2": z.union([z.literal("tidak_ada"), z.record(sku, z.array(z.strictObject({ sku, jumlah: bulat(1, 99) })).min(1).max(10))], "isi tidak_ada atau {SKU_BUNDEL: [{sku, jumlah}]}"),
  "B3.3": z.record(sku, z.custom<number | "0, dikonfirmasi">((v) => v === "0, dikonfirmasi" || (Number.isSafeInteger(v) && (v as number) > 0 && (v as number) <= 999_999_999_999), 'isi angka di atas 0, atau tulis "0, dikonfirmasi" (angka 0 saja ditolak)')),
  "B3.4": teks,
  "B3.5": z.enum(["scalev", "manual"], "pilih scalev atau manual"),
  "B3.6": teks,
  "B3.7": teks,
  ...(retensi as unknown as Record<`B4.${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9}`, z.ZodType<number | "usulan">>),
  "B5.1": z.strictObject({ kanal: z.enum(["telegram", "email", "perekam"], "pilih telegram, email atau perekam (aplikasi hanya mendukung satu kanal)"), penerima_ref: z.string().optional(), token_ref: z.string().optional() }),
  "B5.2": z.array(login).min(1),
  "B5.3": atauUsulan(z.enum(["kritis", "kritis_dan_peringatan"])),
  "B5.4": atauUsulan(bulat(15, 1440)),
  "B5.5": atauUsulan(z.boolean("isi true atau false")),
  "B5.6": teks,
  "B5.7": atauUsulan(bulat(1, 168)),
} satisfies Record<string, z.ZodType>;

export type KodeButir = keyof typeof BUTIR;
export const SEMUA_BUTIR = Object.keys(BUTIR) as KodeButir[];
type Isi = { [K in KodeButir]: z.infer<(typeof BUTIR)[K]> };

const tanggal = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, "format YYYY-MM-DD (pakai tanda kutip)");
const UMUM = {
  bulan_target: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "format YYYY-MM (pakai tanda kutip)"),
  pemilik_utama: login,
  hpp_berlaku_sejak: tanggal,
};

export interface Keputusan extends Isi {
  contoh: boolean;
  bulan_target: string;
  pemilik_utama: string;
  hpp_berlaku_sejak: string;
}

export interface HasilPeriksa {
  /** Butir wajib yang belum diisi, mis. "B1.2" atau "B1.2 → toko-a". */
  kosong: string[];
  galat: string[];
  /** Terisi hanya bila tidak ada butir kosong dan tidak ada galat. */
  data: Keputusan | null;
}

const KUNCI_TERLARANG = /^(password|sandi|kata_sandi|pass|token|secret|rahasia|email|surel|telepon|phone|hp|no_hp|whatsapp|wa|nik)$/i;
const POLA_TERLARANG: [RegExp, string][] = [
  [/[^\s@]+@[^\s@]+\.[A-Za-z]{2,}/, "alamat email"],
  [/(?<!\d)(?:\+?62|0)[\s-]?8(?:[\s-]?\d){8,11}(?!\d)/, "nomor HP"],
  [/\d{6,}:[A-Za-z0-9_-]{30,}/, "token bot"],
  [/\b(?:EAA[A-Za-z0-9]{30,}|sk-[A-Za-z0-9_-]{20,}|AGE-SECRET-KEY-[A-Z0-9]+)/, "token atau kunci rahasia"],
];
/** ID penyedia berupa deret angka panjang; bukan nomor HP. */
const KUNCI_ID = new Set(["id_scalev", "varian_scalev"]);

/** Login boleh berupa email (akun produksi); di tempat lain email tetap ditolak. */
const KUNCI_LOGIN = new Set(["login", "pemilik_utama", "B2.2", "B2.3", "B5.2"]);

function pindai(v: unknown, jalur: string, galat: string[], diId = false, diLogin = false): void {
  if (typeof v === "string") {
    for (const [re, apa] of POLA_TERLARANG) {
      if ((diId && apa === "nomor HP") || (diLogin && apa === "alamat email")) continue;
      if (re.test(v)) galat.push(`${jalur}: berisi ${apa}. Berkas keputusan tidak boleh memuat data pribadi atau rahasia; pakai secret_ref (env:NAMA) atau inisial.`);
    }
  } else if (Array.isArray(v)) v.forEach((x, i) => pindai(x, `${jalur}[${i + 1}]`, galat, diId, diLogin));
  else if (v && typeof v === "object") {
    for (const [k, x] of Object.entries(v)) {
      if (KUNCI_TERLARANG.test(k)) galat.push(`${jalur}.${k}: kolom ini tidak boleh ada di berkas keputusan (sandi, token dan kontak tidak disimpan di berkas).`);
      pindai(x, `${jalur}.${k}`, galat, diId || KUNCI_ID.has(k), KUNCI_LOGIN.has(k));
    }
  }
}

function lubang(v: unknown, jalur: string, out: string[]): void {
  if (v === undefined || v === null || (typeof v === "string" && v.trim() === "")) out.push(jalur);
  else if (Array.isArray(v)) {
    if (v.length === 0) out.push(jalur);
    else v.forEach((x, i) => lubang(x, `${jalur} → baris ${i + 1}`, out));
  } else if (typeof v === "object") {
    const e = Object.entries(v);
    if (e.length === 0) out.push(jalur);
    else e.forEach(([k, x]) => lubang(x, `${jalur} → ${k}`, out));
  }
}

export function periksaBerkas(sumber: string): HasilPeriksa {
  const doc = parseDocument(sumber, { uniqueKeys: true });
  if (doc.errors.length) {
    // Pesan bawaan parser mengutip isi baris; hanya posisi yang ditampilkan.
    const galat = doc.errors.map((e) => `Format YAML salah di baris ${e.linePos?.[0].line ?? "?"}, kolom ${e.linePos?.[0].col ?? "?"} (${e.code}).`);
    return { kosong: [], galat, data: null };
  }
  const raw = doc.toJS() as unknown;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { kosong: [...SEMUA_BUTIR], galat: ["Berkas kosong atau bukan daftar kunci: nilai."], data: null };
  const r = raw as Record<string, unknown>;
  const kosong: string[] = [];
  const galat: string[] = [];
  pindai(r, "berkas", galat);

  const dikenal = new Set<string>(["versi", "contoh", ...Object.keys(UMUM), ...SEMUA_BUTIR]);
  for (const k of Object.keys(r)) if (!dikenal.has(k)) galat.push(`${k}: kunci tidak dikenal (salah ketik?).`);
  if (r.versi !== 1) galat.push("versi: isi 1.");
  if (r.contoh !== undefined && typeof r.contoh !== "boolean") galat.push("contoh: isi true atau false.");

  const ok: Record<string, unknown> = {};
  const skema: Record<string, z.ZodType> = { ...UMUM, ...BUTIR };
  for (const [k, s] of Object.entries(skema)) {
    // Referensi rahasia dan id_scalev boleh tidak ada; sisanya wajib terisi.
    const kosongK: string[] = [];
    lubang(r[k], k, kosongK);
    const wajib = kosongK.filter((j) => !/→ (penerima_ref|token_ref|id_scalev)$/.test(j));
    if (wajib.length) {
      kosong.push(...wajib);
      continue;
    }
    const p = s.safeParse(r[k]);
    if (p.success) ok[k] = p.data;
    else for (const i of p.error.issues) galat.push(`${k}${i.path.length ? " → " + i.path.map((x) => (typeof x === "number" ? `baris ${x + 1}` : String(x))).join(" → ") : ""}: ${i.message}`);
  }
  if (kosong.length === 0 && galat.length === 0) galat.push(...silang(ok as unknown as Keputusan));
  const data = kosong.length || galat.length ? null : ({ ...ok, contoh: r.contoh === true } as unknown as Keputusan);
  return { kosong, galat, data };
}

const ganda = (xs: string[]): string[] => [...new Set(xs.filter((x, i) => xs.indexOf(x) !== i))];

/** Pemeriksaan antar butir. Dijalankan hanya bila setiap butir sudah sah sendiri. */
function silang(k: Keputusan): string[] {
  const g: string[] = [];
  const toko = k["B1.1"].map((t) => t.kode);
  const skus = k["B3.1"].map((p) => p.sku);
  for (const d of ganda(toko)) g.push(`B1.1: kode toko "${d}" ganda.`);
  for (const b of ["B1.2", "B1.4", "B1.5"] as const) {
    for (const t of toko) if (!(t in k[b])) g.push(`${b}: nilai untuk toko "${t}" belum diisi.`);
    for (const t of Object.keys(k[b])) if (!toko.includes(t)) g.push(`${b}: toko "${t}" tidak ada di B1.1.`);
  }
  for (const t of toko) if ((k["B1.5"][t] ?? 0) > (k["B1.4"][t] ?? 0)) g.push(`B1.5: dana tes toko "${t}" melebihi pagu iklan B1.4.`);
  for (const s of Object.keys(k["B1.8"])) if (!skus.includes(s)) g.push(`B1.8: SKU "${s}" tidak ada di B3.1.`);

  const orang = k["B2.1"];
  const logins = orang.map((o) => o.login);
  for (const d of ganda(logins)) g.push(`B2.1: login "${d}" ganda.`);
  for (const o of orang) {
    for (const t of o.toko) if (!toko.includes(t)) g.push(`B2.1: toko "${t}" untuk ${o.login} tidak ada di B1.1.`);
    for (const t of Object.keys(o.peran_toko ?? {})) if (!o.toko.includes(t)) g.push(`B2.1: peran_toko "${t}" untuk ${o.login} tidak ada di daftar tokonya.`);
  }
  const cari = (l: string) => orang.find((o) => o.login === l);
  const utama = cari(k.pemilik_utama);
  if (!utama || !utama.toko.some((t) => peranDiToko(utama, t).includes("pemilik"))) g.push("pemilik_utama: harus salah satu login di B2.1 dengan peran pemilik.");
  else for (const t of toko) if (!utama.toko.includes(t) || !peranDiToko(utama, t).includes("pemilik")) g.push(`B2.1: pemilik utama harus punya akses ke toko "${t}" sebagai pemilik.`);
  const pegangUang = (o: Orang) => semuaPeran(o).some((p) => p === "pemilik" || p === "keuangan");
  const uang = cari(k["B2.2"]);
  if (!uang || !pegangUang(uang)) g.push("B2.2: harus login di B2.1 yang berperan keuangan atau pemilik.");
  // Operator tunggal (keputusan 23 Des): tepat satu pengguna boleh tanpa orang kedua dan tanpa cadangan.
  const tunggal = orang.length === 1;
  if (!tunggal && orang.filter(pegangUang).length < 2) g.push("B2.2: rekonsiliasi Meta butuh dua orang berbeda (empat mata). Minimal dua pengguna berperan keuangan atau pemilik di B2.1.");
  if (!(tunggal && k["B2.3"] === "tidak_ada") && (!cari(k["B2.3"]) || k["B2.3"] === k.pemilik_utama)) g.push("B2.3: cadangan harus login di B2.1 yang berbeda dari pemilik_utama.");
  if (k["B2.4"] !== "tidak_ada") {
    for (const p of k["B2.4"]) {
      const o = cari(p.login);
      if (!o || !o.toko.includes(p.toko)) g.push(`B2.4: ${p.login} tidak terdaftar pada toko "${p.toko}" di B2.1.`);
      else if (peranDiToko(o, p.toko).includes("pemilik")) g.push(`B2.4: pemilik (${p.login}) tidak bisa dibatasi.`);
      if (p.cakupan === "produk" && !p.sku) g.push(`B2.4: cakupan produk untuk ${p.login} butuh daftar sku.`);
      if (p.cakupan === "ditugaskan" && p.sku) g.push(`B2.4: cakupan ditugaskan untuk ${p.login} tidak memakai sku.`);
      for (const s of p.sku ?? []) if (!k["B3.1"].find((x) => x.sku === s)?.varian_scalev[p.toko]) g.push(`B2.4: SKU "${s}" tidak terpetakan di toko "${p.toko}".`);
    }
  }

  for (const d of ganda(skus)) g.push(`B3.1: SKU "${d}" ganda.`);
  for (const p of k["B3.1"]) for (const t of Object.keys(p.varian_scalev)) if (!toko.includes(t)) g.push(`B3.1: ${p.sku} memakai toko "${t}" yang tidak ada di B1.1.`);
  for (const t of toko) for (const d of ganda(k["B3.1"].flatMap((p) => p.varian_scalev[t] ?? []))) g.push(`B3.1: ID varian Scalev ${d} dipakai dua SKU di toko "${t}".`);
  for (const s of skus) if (!(s in k["B3.3"])) g.push(`B3.3: HPP untuk SKU "${s}" belum diisi.`);
  for (const s of Object.keys(k["B3.3"])) if (!skus.includes(s)) g.push(`B3.3: SKU "${s}" tidak ada di B3.1.`);
  const bundel = k["B3.2"] === "tidak_ada" ? {} : k["B3.2"];
  for (const [b, isi] of Object.entries(bundel)) {
    const induk = k["B3.1"].find((p) => p.sku === b);
    if (!induk) {
      g.push(`B3.2: SKU bundel "${b}" tidak ada di B3.1.`);
      continue;
    }
    for (const d of ganda(isi.map((x) => x.sku))) g.push(`B3.2: ${b} memuat "${d}" dua kali.`);
    for (const x of isi) {
      if (x.sku === b || x.sku in bundel) g.push(`B3.2: isi bundel ${b} tidak boleh dirinya atau bundel lain.`);
      const komp = k["B3.1"].find((p) => p.sku === x.sku);
      for (const t of Object.keys(induk.varian_scalev)) if (!komp?.varian_scalev[t]) g.push(`B3.2: komponen "${x.sku}" harus ada di toko "${t}" seperti bundelnya.`);
    }
  }
  for (const p of k["B3.1"]) if (Object.keys(p.varian_scalev).length === 0) g.push(`B3.1: ${p.sku} belum punya ID varian Scalev.`);

  for (const l of k["B5.2"]) if (!cari(l)) g.push(`B5.2: "${l}" tidak ada di B2.1.`);
  const a = alertConfigSchema.safeParse(konfigurasiAlarm(k));
  if (!a.success) for (const i of a.error.issues) g.push(`B5.1 → ${i.path.join(".")}: ${i.message}`);
  return g;
}

type Orang = Isi["B2.1"][number];
export const peranDiToko = (o: Orang, toko: string): Peran[] => urutkanPeran(o.peran_toko?.[toko] ?? o.peran);
/** Semua peran akun (gabungan seluruh tokonya). */
export const semuaPeran = (o: Orang): Peran[] => urutkanPeran(o.toko.flatMap((t) => peranDiToko(o, t)));

/** Izin = gabungan semua peran; urutan hanya menentukan label peran utama. Pemilik selalu ditaruh paling depan. */
export function urutkanPeran(peran: readonly Peran[]): Peran[] {
  const unik = [...new Set(peran)];
  return unik.includes("pemilik") ? ["pemilik", ...unik.filter((p) => p !== "pemilik")] : unik;
}

export function retensiDari(k: Keputusan): RetentionDays {
  return Object.fromEntries(
    RETENTION_KINDS.map((kind, i) => {
      const v = k[`B4.${i + 1}` as "B4.1"];
      return [kind, v === "usulan" ? PROPOSED_RETENTION[kind] : v];
    }),
  ) as RetentionDays;
}

export function konfigurasiAlarm(k: Keputusan, sekarang = PROPOSED_ALERT_CONFIG) {
  const kanal = k["B5.1"].kanal;
  const usul = <T>(v: T | "usulan", u: T): T => (v === "usulan" ? u : v);
  return {
    ...sekarang,
    channel: kanal === "perekam" ? ("recorder" as const) : kanal,
    recipient_ref: k["B5.1"].penerima_ref ?? null,
    token_ref: k["B5.1"].token_ref ?? null,
    min_severity: k["B5.3"] === "kritis_dan_peringatan" ? ("warning" as const) : ("critical" as const),
    repeat_minutes: usul(k["B5.4"], PROPOSED_ALERT_CONFIG.repeat_minutes),
    send_recovery: usul(k["B5.5"], PROPOSED_ALERT_CONFIG.send_recovery),
    backup_max_age_hours: usul(k["B5.7"], PROPOSED_ALERT_CONFIG.backup_max_age_hours),
  };
}
