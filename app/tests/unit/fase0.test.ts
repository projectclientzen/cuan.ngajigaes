import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { normalizePhoneId } from "@/domain/woowa/phone";
import { bacaSampel, daftarBerkas, type Sampel } from "../../scripts/fase0/lib/format";
import { ambilGaram } from "../../scripts/fase0/lib/garam";
import { kodeKeluar, teks } from "../../scripts/fase0/lib/laporan";
import { periksaSisa, samarkan } from "../../scripts/fase0/lib/samarkan";
import { cocokkanScalev } from "../../scripts/fase0/lib/scalev";
import { cocokkanWoowa } from "../../scripts/fase0/lib/woowa";

const FIX = join(process.cwd(), "tests/fixtures/fase0");
const muat = (sumber: "scalev" | "woowa"): Sampel[] => {
  const { akar, berkas } = daftarBerkas(join(FIX, sumber));
  return berkas.map((f) => bacaSampel(akar, f));
};
const klon = <T,>(x: T): T => structuredClone(x);
const cari = (s: Sampel[], bagian: string) => s.find((x) => x.berkas.includes(bagian))!;
const kode = (l: { temuan: { tingkat: string; kode: string }[] }, tingkat = "gagal") => l.temuan.filter((t) => t.tingkat === tingkat).map((t) => t.kode);
const kriteria = (l: { kriteria: { id: string; status: string }[] }, id: string) => l.kriteria.find((k) => k.id === id)!.status;

const MENTAH = {
  event: "order.created",
  unique_id: "evt-9001",
  created_at: "2026-12-10T09:00:00+07:00",
  data: {
    order_id: "SCV-77",
    payment_status: "pending",
    goods_net: 150000,
    invoice_total: 160000,
    customer: { id: "C-8841", name: "Budi Santoso", email: "budi.santoso@gmail.com", phone: "0812-3456-7890", address: "Jl. Mawar No 5 RT 02, Bekasi" },
    shipping_address: "Jl. Melati 9",
    note: "kirim sore, hubungi Ibu Sari di 081234567891",
    items: [{ line_id: "L1", name: "Paket Kopi Premium", quantity: 1, net: 150000 }],
  },
};

describe("fase0:samarkan", () => {
  it("menyamarkan data pribadi dan mempertahankan nominal, ID bisnis, waktu, status, dan nama produk", () => {
    const h = samarkan(MENTAH, { salt: "garam-uji-12345", jenis: "webhook" });
    const s = JSON.stringify(h.out);
    for (const bocor of ["Budi", "Santoso", "budi.santoso", "3456", "7890", "Mawar", "Melati", "Sari", "081234567891", "C-8841"]) expect(s).not.toContain(bocor);
    const o = h.out as typeof MENTAH;
    expect(o.data.goods_net).toBe(150000);
    expect(o.data.invoice_total).toBe(160000);
    expect(o.data.order_id).toBe("SCV-77");
    expect(o.unique_id).toBe("evt-9001");
    expect(o.created_at).toBe("2026-12-10T09:00:00+07:00");
    expect(o.data.items[0]!.name).toBe("Paket Kopi Premium");
    expect(o.data.customer.email.endsWith("@contoh.invalid")).toBe(true);
    expect(periksaSisa(h.out, h)).toEqual([]);
  });

  it("deterministik: garam sama = hasil sama, garam beda = hasil beda; nomor sama di dua berkas tetap sama", () => {
    const a = samarkan(MENTAH, { salt: "garam-satu-aaaa" });
    const b = samarkan(MENTAH, { salt: "garam-satu-aaaa" });
    const c = samarkan(MENTAH, { salt: "garam-dua-bbbb" });
    expect(JSON.stringify(a.out)).toBe(JSON.stringify(b.out));
    expect(JSON.stringify(a.out)).not.toBe(JSON.stringify(c.out));
    const x = samarkan({ from: "0812-3456-7890" }, { salt: "garam-satu-aaaa" }).out as { from: string };
    const y = samarkan({ phone: "0812-3456-7890" }, { salt: "garam-satu-aaaa" }).out as { phone: string };
    expect(x.from).toBe(y.phone);
  });

  it("nomor samaran tetap berbentuk nomor Indonesia yang bisa dinormalisasi, dalam format yang sama", () => {
    for (const asli of ["0812-3456-7890", "+62 812-3456-7890", "6281234567890", "081234567890"]) {
      const out = (samarkan({ phone: asli }, { salt: "garam-satu-aaaa" }).out as { phone: string }).phone;
      expect(out).not.toBe(asli);
      expect(normalizePhoneId(out), asli).not.toBeNull();
      expect(out.replace(/\d/g, "9")).toBe(asli.replace(/\d/g, "9"));
    }
  });

  it("kata STOP dipertahankan (itulah yang diuji), teks bebas lain disamarkan", () => {
    const o = samarkan({ text: "STOP", note: "Halo saya Budi" }, { salt: "garam-satu-aaaa" }).out as { text: string; note: string };
    expect(o.text).toBe("STOP");
    expect(o.note).not.toContain("Budi");
  });

  it("tanda tangan dan token mempertahankan bentuk (hex tetap hex, awalan Bearer tetap)", () => {
    const hex = "3f1a9c0d5e7b2a4c6d8e0f1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e";
    const o = samarkan({ "x-signature": hex, Authorization: "Bearer abcdef1234567890" }, { salt: "garam-satu-aaaa" }).out as Record<string, string>;
    expect(o["x-signature"]).toMatch(/^[0-9a-f]{64}$/);
    expect(o["x-signature"]).not.toBe(hex);
    expect(o.Authorization?.startsWith("Bearer ")).toBe(true);
    expect(o.Authorization).not.toContain("abcdef1234567890");
  });

  it("email, JWT, dan nomor yang terselip di bidang tak dikenal tetap disamarkan", () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.abcDEF123_-xyz";
    const o = samarkan({ info: `hubungi budi@contoh.co.id atau 0812-1111-2222 token ${jwt}` }, { salt: "garam-satu-aaaa" }).out as { info: string };
    expect(o.info).not.toContain("budi@contoh.co.id");
    expect(o.info).not.toContain("1111-2222");
    expect(o.info).not.toContain(jwt);
  });

  it("pemeriksaan sisa menangkap data pribadi yang lolos (nilai asli, email, nomor, JWT)", () => {
    const h = samarkan(MENTAH, { salt: "garam-satu-aaaa" });
    expect(periksaSisa({ catatan: "ada Budi Santoso di sini" }, h).length).toBeGreaterThan(0);
    expect(periksaSisa({ x: "a@b.com" }, { asli: new Set(), hasil: new Set() }).length).toBeGreaterThan(0);
    expect(periksaSisa({ x: "+62 812-3456-7890" }, { asli: new Set(), hasil: new Set() }).length).toBeGreaterThan(0);
    expect(periksaSisa({ x: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.abcDEF123_-xyz" }, { asli: new Set(), hasil: new Set() }).length).toBeGreaterThan(0);
  });

  it("garam: --salt menang atas env, env menang atas berkas, berkas baru dibuat dengan mode aman", () => {
    const dir = mkdtempSync(join(tmpdir(), "f0-garam-"));
    const berkas = join(dir, ".fase0-salt");
    expect(ambilGaram("opsi-12345", { FASE0_SALT: "env-12345678" }, berkas).salt).toBe("opsi-12345");
    expect(ambilGaram(undefined, { FASE0_SALT: "env-12345678" }, berkas).salt).toBe("env-12345678");
    const baru = ambilGaram(undefined, {}, berkas);
    expect(baru.salt.length).toBeGreaterThanOrEqual(32);
    expect(ambilGaram(undefined, {}, berkas).salt).toBe(baru.salt);
    expect(() => ambilGaram("pendek", {}, berkas)).toThrow();
  });

  it("CLI: menulis berkas bersih, nilai asli tidak muncul di keluaran konsol maupun berkas", () => {
    const dir = mkdtempSync(join(tmpdir(), "f0-cli-"));
    mkdirSync(join(dir, "mentah"));
    writeFileSync(join(dir, "mentah", "a.json"), JSON.stringify(MENTAH));
    const r = spawnSync("npx", ["tsx", "scripts/fase0/samarkan.ts", "--masuk", join(dir, "mentah"), "--keluar", join(dir, "samar"), "--sumber", "scalev", "--salt", "garam-uji-12345"], { encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(r.stdout + r.stderr).not.toMatch(/Budi|3456|Mawar/);
    const keluar = readFileSync(join(dir, "samar", "a.json"), "utf8");
    expect(keluar).not.toMatch(/Budi|3456|Mawar|Melati/);
    expect(JSON.parse(keluar)._meta.dimasamarkan).toBe(true);
    // masukan dan keluaran tidak boleh sama
    const sama = spawnSync("npx", ["tsx", "scripts/fase0/samarkan.ts", "--masuk", join(dir, "mentah"), "--keluar", join(dir, "mentah"), "--sumber", "scalev", "--salt", "garam-uji-12345"], { encoding: "utf8" });
    expect(sama.status).toBe(2);
  }, 60_000);
});

describe("fase0:cocokkan Scalev", () => {
  it("sampel sintetis bersih: tanpa selisih, semua kriteria lulus, tetapi berlabel LATIHAN (bukan bukti)", () => {
    const l = cocokkanScalev(muat("scalev"));
    expect(kode(l)).toEqual([]);
    expect(l.kriteria.map((k) => k.status)).toEqual(Array(l.kriteria.length).fill("lulus"));
    expect(l.sintetis).toBe(true);
    expect(teks(l)).toMatch(/LATIHAN/);
    expect(kodeKeluar(l, false)).toBe(0);
  });

  it("bidang wajib hilang dan amplop rusak terdeteksi", () => {
    const s = muat("scalev");
    const a = klon(s);
    delete ((cari(a, "01-order").body as { data: Record<string, unknown> }).data).goods_net;
    expect(kode(cocokkanScalev(a))).toContain("BIDANG_HILANG");
    const b = klon(s);
    delete (cari(b, "02-payment").body as Record<string, unknown>).unique_id;
    expect(kode(cocokkanScalev(b))).toContain("AMPLOP_DITOLAK");
    const c = klon(s);
    delete ((cari(c, "04-refund").body as { data: { refund: Record<string, unknown> } }).data.refund).amount;
    expect(kode(cocokkanScalev(c))).toEqual(expect.arrayContaining(["BIDANG_HILANG"]));
  });

  it("perbedaan tipe dan uang: pecahan, negatif, teks non-angka, mata uang asing, jumlah item tak cocok", () => {
    const base = muat("scalev");
    const ubah = (fn: (d: Record<string, unknown>) => void) => {
      const a = klon(base);
      fn((cari(a, "01-order").body as { data: Record<string, unknown> }).data);
      return cocokkanScalev(a);
    };
    expect(kode(ubah((d) => (d.goods_net = 150000.5)))).toContain("UANG_PECAHAN");
    expect(kode(ubah((d) => (d.goods_net = "150.000")))).toContain("UANG_AMBIGU");
    expect(kode(ubah((d) => (d.goods_net = "1.500.000")))).toContain("UANG_PECAHAN");
    expect(kode(ubah((d) => (d.invoice_total = -1)))).toContain("UANG_NEGATIF");
    expect(kode(ubah((d) => (d.currency = "USD")))).toContain("MATA_UANG");
    expect(kode(ubah((d) => (d.goods_net = 999)))).toContain("DATA_DITOLAK");
    expect(kode(ubah((d) => (d.items = { a: 1 })))).toContain("TIPE_BEDA");
    // angka sebagai teks desimal bulat diterima, tetapi dicatat
    const ok = ubah((d) => (d.invoice_total = "160000.00"));
    expect(kode(ok)).toEqual([]);
    expect(kode(ok, "info")).toContain("TIPE_BEDA");
  });

  it("waktu tanpa zona atau epoch terdeteksi; zona campur diperingatkan", () => {
    const base = muat("scalev");
    const a = klon(base);
    (cari(a, "01-order").body as { data: Record<string, unknown> }).data.created_at = "2026-12-10T09:00:00";
    expect(kode(cocokkanScalev(a))).toContain("WAKTU_TANPA_ZONA");
    const b = klon(base);
    (cari(b, "01-order").body as { data: Record<string, unknown> }).data.updated_at = 1796868000;
    expect(kode(cocokkanScalev(b))).toContain("WAKTU_FORMAT");
    const c = klon(base);
    (cari(c, "01-order").body as { created_at: string }).created_at = "2026-12-10T02:00:00Z";
    expect(kode(cocokkanScalev(c), "peringatan")).toContain("OFFSET_CAMPUR");
  });

  it("status tak dikenal dilaporkan dan ditandai — tidak lagi diam-diam jadi pending (refund, baris pembayaran)", () => {
    const base = muat("scalev");
    const a = klon(base);
    (cari(a, "01-order").body as { data: Record<string, unknown> }).data.payment_status = "menunggu_verifikasi";
    expect(kode(cocokkanScalev(a))).toContain("STATUS_TAK_DIKENAL");
    const b = klon(base);
    ((cari(b, "04-refund").body as { data: { refund: Record<string, unknown> } }).data.refund).status = "processed";
    const l = cocokkanScalev(b);
    expect(l.temuan.find((t) => t.kode === "STATUS_TAK_DIKENAL")?.pesan).toMatch(/karantina/);
    // Adaptor kini menolak payload berstatus refund tak dikenal (PayloadInvalidError), bukan memetakan ke pending.
    const rejected = l.temuan.filter((t) => t.kode === "DATA_DITOLAK");
    expect(rejected.length).toBeGreaterThan(0);
    expect(kriteria(l, "S1")).toBe("gagal");
  });

  it("event tak dikenal tidak diam-diam dianggap lulus", () => {
    const a = klon(muat("scalev"));
    (cari(a, "01-order").body as { event: string }).event = "order.epayment_created";
    const l = cocokkanScalev(a);
    expect(kode(l, "peringatan")).toContain("EVENT_TAK_DIPROSES");
    expect(kriteria(l, "S4")).toBe("belum_terbukti");
  });

  it("tanda tangan: header hilang, bentuk salah, skema env berbeda", () => {
    const base = muat("scalev");
    const a = klon(base);
    delete cari(a, "01-order").meta.headers!["x-scalev-hmac-sha256"];
    expect(kode(cocokkanScalev(a))).toContain("TANDA_TANGAN_HEADER");
    const b = klon(base);
    cari(b, "01-order").meta.headers!["x-scalev-hmac-sha256"] = "bukan-hmac";
    expect(kode(cocokkanScalev(b))).toContain("TANDA_TANGAN_BENTUK");
    const c = cocokkanScalev(klon(base), { env: { NG_SCALEV_SIG_ENCODING: "hex" } });
    expect(kode(c)).toContain("TANDA_TANGAN_BENTUK");
    expect(kriteria(cocokkanScalev(klon(base).map((x) => ({ ...x, meta: { ...x.meta, headers: undefined } }))), "S7")).toBe("belum_terbukti");
  });

  it("unique_id sama berisi payload beda, urutan paid setelah settled, dan webhook vs API berbeda dilaporkan", () => {
    const base = muat("scalev");
    const a = klon(base);
    (cari(a, "03b-").body as { data: { payment: { amount: number } } }).data.payment.amount = 1;
    expect(kode(cocokkanScalev(a))).toContain("UNIQUE_ID_BEDA_ISI");
    const b = klon(base);
    const d = (cari(b, "02-payment").body as { data: Record<string, unknown> }).data;
    d.paid_at = "2026-12-20T09:05:00+07:00";
    (d.payment as Record<string, unknown>).paid_at = "2026-12-20T09:05:00+07:00";
    expect(kode(cocokkanScalev(b))).toContain("URUTAN_WAKTU");
    const c = klon(base);
    (cari(c, "api-order").body as { data: Record<string, unknown> }).data.goods_net = 140000;
    (cari(c, "api-order").body as { data: { items: { net: number }[] } }).data.items[0]!.net = 90000;
    expect(kode(cocokkanScalev(c))).toContain("WEBHOOK_API_BEDA");
  });

  it("API: order tanpa order_id ditolak, daftar tanpa next_cursor atau tanpa zona", () => {
    const base = muat("scalev");
    // Order root-level (kontrak nyata) tanpa order_id = tidak bisa dipakai → API_BENTUK.
    const a = klon(base);
    const oa = cari(a, "api-order");
    const dataA = oa.body as { data?: Record<string, unknown> } & Record<string, unknown>;
    const isi = (dataA.data ?? dataA) as Record<string, unknown>;
    delete isi.order_id;
    oa.body = isi;
    const ka = kode(cocokkanScalev(a));
    expect(ka.some((x) => x === "BIDANG_HILANG" || x === "API_BENTUK" || x === "DATA_DITOLAK")).toBe(true);
    const b = klon(base);
    delete (cari(b, "api-daftar").body as Record<string, unknown>).next_cursor;
    const lb = cocokkanScalev(b);
    expect(kode(lb)).toContain("API_KURSOR");
    expect(kriteria(lb, "S5")).toBe("gagal");
    const c = klon(base);
    (cari(c, "api-daftar").body as { data: { last_updated_at: string }[] }).data[0]!.last_updated_at = "2026-12-12 08:00:00";
    expect(kode(cocokkanScalev(c))).toContain("WAKTU_TANPA_ZONA");
  });

  it("kriteria belum terbukti bila sampel tidak mencakupnya; --ketat mengubah kode keluar; sampel nyata tidak berlabel latihan", () => {
    const hanyaOrder = klon(muat("scalev")).filter((s) => s.berkas.includes("01-order"));
    const l = cocokkanScalev(hanyaOrder);
    expect(kriteria(l, "S2")).toBe("belum_terbukti");
    expect(kriteria(l, "S5")).toBe("belum_terbukti");
    expect(kriteria(l, "S6")).toBe("belum_terbukti");
    expect(kodeKeluar(l, false)).toBe(0);
    expect(kodeKeluar(l, true)).toBe(1);
    const nyata = hanyaOrder.map((s) => ({ ...s, meta: { ...s.meta, sintetis: false } }));
    expect(teks(cocokkanScalev(nyata))).not.toMatch(/LATIHAN/);
  });

  it("bidang tambahan yang tidak dibaca adaptor dicatat sebagai info", () => {
    const a = klon(muat("scalev"));
    (cari(a, "01-order").body as { data: Record<string, unknown> }).data.shipping_cost = 10000;
    expect(cocokkanScalev(a).temuan.some((t) => t.kode === "BIDANG_TAMBAHAN" && t.pesan.includes("shipping_cost"))).toBe(true);
  });

  it("laporan hanya mencetak nama bidang dan kosakata status/event, bukan data pelanggan atau uang", () => {
    const a = klon(muat("scalev"));
    const d = (cari(a, "01-order").body as { data: { customer: Record<string, unknown>; goods_net: unknown } }).data;
    d.customer = { id: "CUST-RAHASIA-1", name: "Nama Asli Pelanggan" };
    d.goods_net = 123456.789;
    const out = teks(cocokkanScalev(a));
    expect(out).not.toContain("Nama Asli Pelanggan");
    expect(out).not.toContain("CUST-RAHASIA-1");
    expect(out).not.toContain("123456");
  });
});

describe("fase0:cocokkan WooWa", () => {
  it("sampel sintetis bersih: tanpa selisih; U05 belum terbukti tanpa bukti idempotensi; LATIHAN", () => {
    const l = cocokkanWoowa(muat("woowa"));
    expect(kode(l)).toEqual([]);
    expect(kriteria(l, "W2")).toBe("belum_terbukti");
    for (const id of ["W1", "W3", "W4", "W5", "W6"]) expect(kriteria(l, id), id).toBe("lulus");
    expect(teks(l)).toMatch(/LATIHAN/);
    expect(kodeKeluar(l, true)).toBe(1);
  });

  it("U05 lulus hanya bila bukti idempotensi dari WooWa dicatat pada sampel timeout", () => {
    const a = klon(muat("woowa"));
    cari(a, "kirim-timeout").meta.bukti_idempoten = "Dukungan WooWa 2026-12-20: kirim idempoten via reference";
    expect(kriteria(cocokkanWoowa(a), "W2")).toBe("lulus");
  });

  it("respons sukses tanpa id pesan, atau gagal tanpa kode, tidak dianggap diterima/ditolak", () => {
    const a = klon(muat("woowa"));
    cari(a, "kirim-diterima").body = { status: "accepted" };
    const l = cocokkanWoowa(a);
    expect(kode(l)).toContain("KIRIM_AMBIGU");
    expect(kriteria(l, "W1")).toBe("gagal");
    const b = klon(muat("woowa"));
    cari(b, "kirim-ditolak-nomor").body = { status: "rejected" };
    expect(kode(cocokkanWoowa(b))).toContain("KIRIM_AMBIGU");
    const c = klon(muat("woowa"));
    cari(c, "kirim-diterima").body = { success: false, provider_ref: "X" };
    expect(kode(cocokkanWoowa(c))).toContain("KIRIM_KONTRADIKSI");
  });

  it("retryable yang hanya ditebak dari status HTTP diperingatkan", () => {
    const a = klon(muat("woowa"));
    cari(a, "batas-laju").body = { status: "rejected", error: { code: "RATE_LIMIT" } };
    const l = cocokkanWoowa(a);
    expect(kode(l, "peringatan")).toContain("RETRYABLE_DITEBAK");
  });

  it("status tak dikenal, bidang hilang, dan tanpa kunci bukti", () => {
    const a = klon(muat("woowa"));
    cari(a, "status-terkirim").body = { state: "aneh", provider_ref: "WW-1" };
    expect(kode(cocokkanWoowa(a))).toContain("STATUS_TAK_DIKENAL");
    const b = klon(muat("woowa"));
    cari(b, "status-terkirim").body = { state: "delivered" };
    const lb = cocokkanWoowa(b);
    expect(kode(lb)).toContain("STATUS_PROVIDER_REF");
    expect(kode(lb, "peringatan")).toContain("STATUS_EVIDENCE_KEY");
  });

  it("webhook: tanpa kunci event, waktu epoch/tanpa zona, tanpa id pesan, kunci sama beda isi", () => {
    const base = muat("woowa");
    const a = klon(base);
    delete (cari(a, "webhook-diterima").body as Record<string, unknown>).event_key;
    expect(kode(cocokkanWoowa(a))).toContain("WEBHOOK_EVENT_KEY");
    const b = klon(base);
    (cari(b, "webhook-diterima").body as Record<string, unknown>).occurred_at = 1796868000;
    expect(kode(cocokkanWoowa(b))).toContain("WEBHOOK_WAKTU");
    const c = klon(base);
    (cari(c, "webhook-diterima").body as Record<string, unknown>).occurred_at = "2026-12-14T10:00:05";
    expect(kode(cocokkanWoowa(c))).toContain("WEBHOOK_WAKTU");
    const d = klon(base);
    delete (cari(d, "webhook-gagal").body as Record<string, unknown>).provider_ref;
    expect(kode(cocokkanWoowa(d))).toContain("WEBHOOK_PROVIDER_REF");
    const e = klon(base);
    (cari(e, "sampai-kirim-ulang").body as Record<string, unknown>).provider_ref = "WW-BEDA";
    expect(kode(cocokkanWoowa(e))).toContain("EVENT_KEY_BEDA_ISI");
  });

  it("balasan masuk: nomor tak bisa dinormalisasi, tanpa pengirim, tanpa kata STOP", () => {
    const base = muat("woowa");
    const a = klon(base);
    (cari(a, "balasan-stop").body as Record<string, unknown>).from = "12345";
    const la = cocokkanWoowa(a);
    expect(kode(la)).toContain("WEBHOOK_PENGIRIM");
    expect(kriteria(la, "W5")).toBe("gagal");
    const b = klon(base);
    delete (cari(b, "balasan-stop").body as Record<string, unknown>).from;
    expect(kode(cocokkanWoowa(b))).toContain("WEBHOOK_PENGIRIM");
    const c = klon(base);
    (cari(c, "balasan-stop").body as Record<string, unknown>).text = "terima kasih";
    expect(kriteria(cocokkanWoowa(c), "W5")).toBe("belum_terbukti");
  });

  it("tanda tangan: header tak dikenal dan bentuk salah", () => {
    const base = muat("woowa");
    const a = klon(base);
    cari(a, "webhook-diterima").meta.headers = { "x-lain": "abc" };
    expect(kode(cocokkanWoowa(a))).toContain("TANDA_TANGAN_HEADER");
    const b = klon(base);
    cari(b, "webhook-diterima").meta.headers = { "x-woowa-signature": "pendek" };
    expect(kode(cocokkanWoowa(b))).toContain("TANDA_TANGAN_BENTUK");
  });

  it("pemetaan.json mengganti jalur bidang dan nilai status tanpa mengubah kode", () => {
    const a = klon(muat("woowa"));
    cari(a, "kirim-diterima").body = { result: { messageId: "XY-1" } };
    expect(kode(cocokkanWoowa(a))).toContain("KIRIM_AMBIGU");
    const l = cocokkanWoowa(a, { kirim: { providerRef: "result.messageId" } });
    expect(kode(l)).toEqual([]);
    const b = klon(muat("woowa"));
    cari(b, "status-terkirim").body = { state: "SAMPAI", provider_ref: "W", evidence_key: "e" };
    expect(kode(cocokkanWoowa(b))).toContain("STATUS_TAK_DIKENAL");
    expect(kode(cocokkanWoowa(b, { nilaiStatus: { sampai: "delivered" } }))).toEqual([]);
    expect(() => cocokkanWoowa(a, { kirim: { tidakAda: "x" } })).toThrow(/tidak dikenal/);
  });
});

describe("fase0: jaminan keamanan alat", () => {
  const dirKode = join(process.cwd(), "scripts/fase0");
  const semua = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? semua(join(d, e.name)) : [join(d, e.name)]));

  it("kode alat tidak memuat pemanggil jaringan atau proses luar", () => {
    const berkas = semua(dirKode).filter((f) => f.endsWith(".ts"));
    expect(berkas.length).toBeGreaterThanOrEqual(8);
    for (const f of berkas) {
      const src = readFileSync(f, "utf8");
      expect(src, f).not.toMatch(/\bfetch\s*\(/);
      expect(src, f).not.toMatch(/from\s+["'](node:)?(http|https|http2|net|tls|dgram|dns|child_process|worker_threads)["']/);
      expect(src, f).not.toMatch(/\b(XMLHttpRequest|WebSocket|axios|undici|node-fetch)\b/);
      expect(src, f).not.toMatch(/process\.env\.(DATABASE_URL|NG_SCALEV|WOOWA|META)/);
      expect(src, f).not.toMatch(/src\/server\/(db|secrets)|read-client|woowa\/locked/);
    }
  });

  it("semua sampel di tests/fixtures/fase0 bebas nomor/email nyata; sampel nyata wajib berlabel nyata-tersamarkan", () => {
    let nyata = 0;
    for (const sumber of ["scalev", "woowa"] as const) {
      for (const s of muat(sumber)) {
        // Sampel boleh sintetis (latihan alat) ATAU respons nyata yang sudah disamarkan.
        if (s.meta.sintetis === true) {
          // sintetis: lolos
        } else {
          expect(s.meta.label, s.berkas).toBe("nyata-tersamarkan");
          expect(s.meta.dimasamarkan, s.berkas).toBe(true);
          nyata++;
        }
        const isi = JSON.stringify(s.body);
        expect(isi, s.berkas).not.toMatch(/@(?!contoh\.invalid)/);
        const telp = isi.match(/(\+?62|0)[\s-]?8[\d\s-]{7,}/g) ?? [];
        for (const t of telp) expect(t.replace(/\D/g, ""), s.berkas).toMatch(/0000/);
      }
    }
    expect(nyata, "minimal satu sampel respons nyata tersamarkan").toBeGreaterThan(0);
  });

  it("fixture nyata-tersamarkan tidak memuat phone, email atau alamat pelanggan", () => {
    const kunci = (v: unknown): string[] =>
      v && typeof v === "object" ? Object.entries(v).flatMap(([k, x]) => [k, ...kunci(x)]) : [];
    const nyata = muat("scalev").concat(muat("woowa")).filter((s) => s.meta.label === "nyata-tersamarkan");
    expect(nyata.length).toBeGreaterThan(0);
    for (const s of nyata) expect(kunci(s.body).filter((k) => /phone|email|address|alamat|telepon/i.test(k)), s.berkas).toEqual([]);
  });

  it("CLI cocokkan: kode keluar 0 untuk sampel bersih, 1 untuk selisih, 2 untuk masukan rusak; keluaran --json valid", () => {
    const jalan = (...a: string[]) => spawnSync("npx", ["tsx", "scripts/fase0/cocokkan.ts", ...a], { encoding: "utf8" });
    const ok = jalan("--sumber", "scalev", "--masuk", "tests/fixtures/fase0/scalev", "--json");
    expect(ok.status).toBe(0);
    expect(JSON.parse(ok.stdout).sumber).toBe("scalev");
    const dir = mkdtempSync(join(tmpdir(), "f0-bad-"));
    const rusak = klon(muat("scalev").find((s) => s.berkas.includes("01-order"))!);
    delete (rusak.body as { data: Record<string, unknown> }).data.goods_net;
    writeFileSync(join(dir, "x.json"), JSON.stringify({ _meta: rusak.meta, body: rusak.body }));
    expect(jalan("--sumber", "scalev", "--masuk", dir).status).toBe(1);
    expect(jalan("--sumber", "scalev", "--masuk", join(dir, "tidak-ada")).status).toBe(2);
    expect(jalan("--sumber", "lain", "--masuk", dir).status).toBe(2);
  }, 60_000);
});
