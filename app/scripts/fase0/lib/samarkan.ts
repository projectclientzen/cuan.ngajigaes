// Penyamaran sampel payload untuk Fase 0. Murni dan deterministik: isi yang sama + garam yang sama = hasil yang sama,
// sehingga nilai yang sama (mis. satu nomor di tiga event) tetap saling cocok setelah disamarkan.
//
// Yang disamarkan: nama, nomor telepon, email, alamat, ID pelanggan/kontak, token, rahasia, tanda tangan, teks bebas.
// Yang dipertahankan: nominal, ID order/event/pembayaran, waktu, status, nama bidang, struktur (itu yang dicocokkan).
// Samaran mempertahankan BENTUK (panjang, pemisah, awalan +62/08, huruf/angka) agar pemeriksaan kontrak tetap bermakna.
// Tidak ada nilai asli yang dicetak ke log. Tidak ada jaringan.
import { createHmac } from "node:crypto";
import { isStopKeyword, normalizePhoneId } from "../../../src/domain/woowa/phone";
import { isObj, type Jenis, type Obj } from "./format";

export type Kategori = "nama" | "telepon" | "email" | "alamat" | "id_orang" | "rahasia" | "teks" | "pola";

export interface HasilSamar {
  out: unknown;
  hitung: Record<Kategori, number>;
  /** Nilai asli yang disamarkan (hanya untuk pemeriksaan sisa; jangan dicetak). */
  asli: Set<string>;
  /** Nilai samaran yang dihasilkan (dikecualikan dari pemindaian sisa). */
  hasil: Set<string>;
  /** Bidang tak dikenali yang tampak seperti teks bebas: perlu mata manusia. */
  peringatan: string[];
}

const norm = (k: string) => k.toLowerCase().replace(/[^a-z0-9]/g, "");

const KEY_NAMA = new Set(["name", "nama", "fullname", "customername", "namapelanggan", "recipient", "recipientname", "receiver", "receivername", "penerima", "pushname", "contactname", "buyername", "sendername", "username", "firstname", "lastname", "displayname"]);
const KEY_TELEPON = new Set(["phone", "phonenumber", "telepon", "telp", "tlp", "hp", "nohp", "wa", "whatsapp", "msisdn", "mobile", "from", "to", "sender", "destination", "dest", "number", "customerphone", "recipientphone", "contactphone"]);
const KEY_EMAIL = new Set(["email", "mail", "emailaddress", "customeremail"]);
const KEY_ALAMAT = new Set(["address", "alamat", "street", "jalan", "village", "kelurahan", "district", "kecamatan", "city", "kota", "province", "provinsi", "postal", "postalcode", "zip", "zipcode", "kodepos", "location", "lokasi", "addressline", "addressline1", "addressline2", "shippingaddress", "billingaddress"]);
const KEY_TEKS_BEBAS = new Set(["note", "notes", "catatan", "pesan", "text", "caption", "content", "memo", "remark", "remarks", "customernote", "messagebody", "body", "reply", "komentar", "comment"]);
const PARENT_ORANG = new Set(["customer", "contact", "recipient", "user", "buyer", "pelanggan", "kontak", "sender", "receiver", "penerima"]);
// "name" di bawah induk ini adalah nama produk/toko/metode, bukan orang
const BUKAN_ORANG = new Set(["items", "item", "products", "product", "variants", "variant", "lines", "produk", "varian", "store", "toko", "shop", "brand", "template", "channel", "courier", "kurir", "bank", "payment", "method", "metode"]);
const KEY_ID_KUNCI = ["customerid", "contactid", "userid", "buyerid", "pelangganid", "kontakid"];
// kunci yang memuat salah satu potongan ini dianggap rahasia
const POTONG_RAHASIA = ["token", "secret", "signature", "hmac", "authorization", "apikey", "password", "passwd", "cookie", "credential", "bearer"];
// kunci identitas bisnis yang tidak diproses sebagai pola (tetap terlihat agar pencocokan jalan)
const KEY_ID_BISNIS = new Set(["orderid", "uniqueid", "event", "eventkey", "eventid", "providerref", "evidencekey", "idempotencykey", "paymentid", "refundid", "lineid", "variantid", "id", "payref", "ref", "externalid", "messageid", "cursor", "nextcursor"]);

const RE_EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const RE_JWT = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g;
const RE_PHONE = /(?<![\w])(\+?62|0)[\s().-]*8[\d\s().-]{7,16}\d(?![\w])/g;
const RE_HEX_PANJANG = /\b[0-9a-fA-F]{32,}\b/;
const RE_B64_PANJANG = /\b[A-Za-z0-9+/_-]{40,}={0,2}\b/;

export interface PilihanSamar {
  salt: string;
  jenis?: Jenis | null;
}

function kosong(): Record<Kategori, number> {
  return { nama: 0, telepon: 0, email: 0, alamat: 0, id_orang: 0, rahasia: 0, teks: 0, pola: 0 };
}

const ALFA_KECIL = "abcdefghijklmnopqrstuvwxyz";
const ALFA_BESAR = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const DIGIT = "0123456789";
const HEX = "0123456789abcdef";

class Penyamar {
  readonly asli = new Set<string>();
  readonly hasil = new Set<string>();
  readonly hitung = kosong();
  readonly peringatan: string[] = [];
  constructor(private readonly o: PilihanSamar) {}

  private bytes(kategori: string, nilai: string, n: number): Buffer {
    const out: Buffer[] = [];
    let len = 0;
    for (let i = 0; len < n; i++) {
      const b = createHmac("sha256", this.o.salt).update(`${kategori}\0${i}\0${nilai}`).digest();
      out.push(b);
      len += b.length;
    }
    return Buffer.concat(out).subarray(0, n);
  }

  /** Samaran yang mempertahankan bentuk: huruf jadi huruf (kapitalisasi sama), angka jadi angka, simbol tetap. */
  private bentuk(kategori: string, nilai: string, lewati = 0): string {
    const b = this.bytes(kategori, nilai, nilai.length);
    if (lewati === 0 && /^[0-9a-fA-F]{16,}$/.test(nilai)) {
      // heksadesimal tetap heksadesimal (tanda tangan HMAC hex harus tetap lolos pemeriksaan bentuk)
      const besar = /[A-F]/.test(nilai);
      const h = Array.from(nilai, (_, i) => HEX[b[i]! % 16]!).join("");
      return h === nilai.toLowerCase() ? h.slice(0, -1) + HEX[(HEX.indexOf(h.slice(-1)) + 1) % 16] : besar ? h.toUpperCase() : h;
    }
    let s = "";
    for (let i = 0; i < nilai.length; i++) {
      const c = nilai[i]!;
      const r = b[i]!;
      if (i < lewati) s += c;
      else if (/[0-9]/.test(c)) s += DIGIT[r % 10];
      else if (/[a-z]/.test(c)) s += ALFA_KECIL[r % 26];
      else if (/[A-Z]/.test(c)) s += ALFA_BESAR[r % 26];
      else s += c;
    }
    if (s === nilai && nilai.length > lewati && /[A-Za-z0-9]/.test(nilai.slice(lewati))) {
      // kebetulan identik: geser karakter terakhir yang bisa diganti
      const arr = s.split("");
      for (let i = arr.length - 1; i >= lewati; i--) {
        const c = arr[i]!;
        if (/[0-9]/.test(c)) { arr[i] = DIGIT[(Number(c) + 1) % 10]!; break; }
        if (/[a-z]/.test(c)) { arr[i] = ALFA_KECIL[(ALFA_KECIL.indexOf(c) + 1) % 26]!; break; }
        if (/[A-Z]/.test(c)) { arr[i] = ALFA_BESAR[(ALFA_BESAR.indexOf(c) + 1) % 26]!; break; }
      }
      s = arr.join("");
    }
    return s;
  }

  private catat(kat: Kategori, asli: string, hasil: string): string {
    this.hitung[kat]++;
    if (asli.trim().length >= 3) this.asli.add(asli.trim());
    this.hasil.add(hasil);
    return hasil;
  }

  nama(v: string): string {
    const h = this.bytes("nama", v, 3).toString("hex");
    return this.catat("nama", v, `Pelanggan Samar ${h}`);
  }

  telepon(v: string): string {
    // pertahankan awalan (+62 / 62 / 0 / spasi) dan pemisah; samarkan sisa digit, digit pertama sisa dijaga "8"
    const m = /^(\s*\+?\s*62[\s().-]*|\s*0[\s().-]*|\s*)/.exec(v);
    const awal = m?.[0] ?? "";
    const sisa = v.slice(awal.length);
    const b = this.bytes("telepon", v.replace(/\D/g, ""), sisa.length);
    let s = "";
    let pertama = true;
    for (let i = 0; i < sisa.length; i++) {
      const c = sisa[i]!;
      if (/[0-9]/.test(c)) {
        s += pertama ? "8" : DIGIT[b[i]! % 10];
        pertama = false;
      } else s += c;
    }
    let hasil = awal + s;
    if (hasil.replace(/\D/g, "") === v.replace(/\D/g, "")) {
      const d = hasil.split("");
      for (let i = d.length - 1; i >= 0; i--) if (/[0-9]/.test(d[i]!) && i > awal.length) { d[i] = DIGIT[(Number(d[i]) + 1) % 10]!; break; }
      hasil = d.join("");
    }
    // simpan juga bentuk digit asli agar pemindaian sisa menangkap nomor yang tertulis dengan format lain
    const digit = v.replace(/\D/g, "");
    if (digit.length >= 8) this.asli.add(digit.slice(-9));
    return this.catat("telepon", v, hasil);
  }

  email(v: string): string {
    const h = this.bytes("email", v.toLowerCase(), 5).toString("hex");
    return this.catat("email", v, `u${h}@contoh.invalid`);
  }

  alamat(v: string): string {
    if (/^\d+$/.test(v.trim())) return this.catat("alamat", v, this.bentuk("alamat", v));
    return this.catat("alamat", v, `Alamat Samar ${this.bytes("alamat", v, 3).toString("hex")}`);
  }

  idOrang(v: string): string {
    return this.catat("id_orang", v, this.bentuk("id_orang", v));
  }

  rahasia(v: string): string {
    // pertahankan awalan skema seperti "Bearer " / "sha256=" agar bentuk header tetap bisa diperiksa
    const m = /^((?:Bearer|Basic|Token)\s+|sha\d+=)/i.exec(v);
    const awal = m?.[0] ?? "";
    return this.catat("rahasia", v, awal + this.bentuk("rahasia", v.slice(awal.length)));
  }

  teks(v: string): string {
    if (isStopKeyword(v)) return v; // kata STOP justru yang diuji; bukan data pribadi
    const h = this.bytes("teks", v, 2).toString("hex");
    return this.catat("teks", v, `[teks disamarkan, ${v.length} karakter, ${h}]`);
  }

  /** Pola dalam teks yang kuncinya tidak dikenali: email, JWT, nomor telepon. */
  pola(v: string): string {
    let s = v;
    s = s.replace(RE_JWT, (x) => this.catat("pola", x, this.bentuk("jwt", x)));
    s = s.replace(RE_EMAIL, (x) => this.catat("pola", x, `u${this.bytes("email", x.toLowerCase(), 5).toString("hex")}@contoh.invalid`));
    s = s.replace(RE_PHONE, (x) => (normalizePhoneId(x) ? this.telepon(x) : x));
    return s;
  }

  periksaTeksBebas(jalur: string, v: string): void {
    if (v.length >= 40 && /\s/.test(v)) this.peringatan.push(`${jalur}: teks panjang pada bidang tak dikenal, periksa manual`);
  }
}

function adalahKeyTeleponPasti(k: string): boolean {
  return KEY_TELEPON.has(k);
}

function samarNilai(p: Penyamar, kunci: string | null, induk: string | null, v: unknown, jalur: string, ctx: { jenis: Jenis | null | undefined }): unknown {
  if (Array.isArray(v)) return v.map((x, i) => samarNilai(p, kunci, induk, x, `${jalur}[${i}]`, ctx));
  if (isObj(v)) {
    const out: Obj = {};
    for (const [k, x] of Object.entries(v)) out[k] = samarNilai(p, k, kunci, x, jalur ? `${jalur}.${k}` : k, ctx);
    return out;
  }
  const nk = kunci ? norm(kunci) : "";
  const indukN = induk ? norm(induk) : "";
  if (typeof v === "number" && kunci) {
    // nomor telepon yang terlanjur berupa angka JSON
    if (adalahKeyTeleponPasti(nk) && Number.isInteger(v) && String(v).length >= 9) return Number(p.telepon(String(v)).replace(/\D/g, "")) || v;
    return v;
  }
  if (typeof v !== "string" || !kunci) return typeof v === "string" ? p.pola(v) : v;
  if (v === "") return v;

  if (POTONG_RAHASIA.some((x) => nk.includes(x))) return p.rahasia(v);
  if (KEY_EMAIL.has(nk)) return p.email(v);
  if (KEY_NAMA.has(nk) && !((nk === "name" || nk === "nama") && BUKAN_ORANG.has(indukN))) return p.nama(v);
  if (adalahKeyTeleponPasti(nk)) return normalizePhoneId(v) || /\d{8,}/.test(v.replace(/\D/g, "")) ? p.telepon(v) : p.pola(v);
  if (KEY_ALAMAT.has(nk)) return p.alamat(v);
  if (KEY_ID_KUNCI.includes(nk) || (nk === "id" && PARENT_ORANG.has(indukN))) return p.idOrang(v);
  if (nk === "message" && ctx.jenis === "webhook") return p.teks(v);
  if (KEY_TEKS_BEBAS.has(nk)) return p.teks(v);
  if (KEY_ID_BISNIS.has(nk)) return p.pola(v); // ID bisnis tetap, tetapi email/JWT/nomor yang terselip tetap disamarkan
  const s = p.pola(v);
  if (s === v) p.periksaTeksBebas(jalur, v);
  return s;
}

export function samarkan(doc: unknown, pilihan: PilihanSamar): HasilSamar {
  const p = new Penyamar(pilihan);
  const out = samarNilai(p, null, null, doc, "", { jenis: pilihan.jenis });
  return { out, hitung: p.hitung, asli: p.asli, hasil: p.hasil, peringatan: p.peringatan };
}

/** Kumpulkan semua string (nilai dan kunci) dari dokumen. */
function semuaString(v: unknown, acc: string[] = [], jalur = ""): { jalur: string; s: string }[] {
  const out: { jalur: string; s: string }[] = [];
  const walk = (x: unknown, j: string, kunci: string | null) => {
    if (typeof x === "string") out.push({ jalur: kunci ?? j, s: x });
    else if (typeof x === "number") out.push({ jalur: kunci ?? j, s: String(x) });
    else if (Array.isArray(x)) x.forEach((y, i) => walk(y, `${j}[${i}]`, kunci));
    else if (isObj(x)) for (const [k, y] of Object.entries(x)) walk(y, j ? `${j}.${k}` : k, k);
  };
  void acc; void jalur;
  walk(v, "", null);
  return out;
}

/**
 * Pemeriksaan sisa: nilai asli yang tersamar tidak boleh muncul lagi di keluaran, dan keluaran tidak boleh memuat pola data pribadi
 * yang bukan hasil penyamaran. Mengembalikan daftar temuan TANPA mencetak nilainya.
 */
export function periksaSisa(keluaran: unknown, h: Pick<HasilSamar, "asli" | "hasil">): string[] {
  const temuan: string[] = [];
  const strings = semuaString(keluaran);
  const gabung = strings.map((x) => x.s.toLowerCase()).join("\n");
  const digitGabung = strings.map((x) => x.s.replace(/\D/g, "")).join("|");
  for (const a of h.asli) {
    if (/^\d{8,9}$/.test(a)) {
      if (digitGabung.includes(a)) temuan.push("digit nomor telepon asli masih ada di keluaran");
    } else if (a.length >= 3 && gabung.includes(a.toLowerCase())) temuan.push("nilai asli yang seharusnya disamarkan masih ada di keluaran");
  }
  for (const { jalur, s } of strings) {
    if (h.hasil.has(s)) continue;
    const nk = norm(jalur.split(".").pop()?.replace(/\[\d+\]/g, "") ?? "");
    const emailAsing = (s.match(RE_EMAIL) ?? []).filter((e) => !e.endsWith("@contoh.invalid"));
    if (emailAsing.length) temuan.push(`${jalur}: email asli`);
    if (RE_JWT.test(s)) temuan.push(`${jalur}: JWT`);
    RE_JWT.lastIndex = 0;
    for (const m of s.match(RE_PHONE) ?? []) if (normalizePhoneId(m) && !h.hasil.has(m)) temuan.push(`${jalur}: nomor telepon`);
    if (!KEY_ID_BISNIS.has(nk) && !POTONG_RAHASIA.some((x) => nk.includes(x)) && (RE_HEX_PANJANG.test(s) || RE_B64_PANJANG.test(s))) temuan.push(`${jalur}: string panjang mirip token`);
  }
  return [...new Set(temuan)];
}

export function jumlahDisamarkan(h: Record<Kategori, number>): number {
  return Object.values(h).reduce((a, b) => a + b, 0);
}
