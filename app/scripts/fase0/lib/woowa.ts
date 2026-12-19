// Pencocok kontrak WooWa. BERBEDA dari Scalev: belum ada adaptor nyata atau pengurai webhook WooWa di kode (transport nyata terkunci).
// Maka kontrak pembandingnya adalah KONTRAK KANONIK internal: SendResult, LookupResult dan ProviderEvent
// (src/server/woowa/transport.ts, model.ts, domain/woowa/types.ts). Alat ini memeriksa apakah respons nyata WooWa BISA dipetakan
// ke kontrak itu tanpa menebak. Jalur bidang bisa diganti lewat pemetaan.json di folder sampel.
// Tidak ada jaringan.
import { EVIDENCE_KINDS } from "../../../src/domain/woowa/types";
import { isStopKeyword, normalizePhoneId } from "../../../src/domain/woowa/phone";
import { isObj, jenisSampel, type Sampel } from "./format";
import { Pencatat, type Kriteria, type Laporan } from "./laporan";

export interface Pemetaan {
  kirim: { providerRef: string[]; kode: string[]; retryable: string[]; pesan: string[] };
  status: { state: string[]; providerRef: string[]; evidenceKey: string[]; ditemukan: string[] };
  webhook: { eventKey: string[]; kind: string[]; providerRef: string[]; occurredAt: string[]; from: string[]; teks: string[]; idempotencyKey: string[] };
  /** nilai status penyedia -> kind kanonik (accepted|delivered|read|replied|failed|inbound) */
  nilaiStatus: Record<string, string>;
  header: { tandaTangan: string[] };
}

export const PEMETAAN_BAWAAN: Pemetaan = {
  kirim: {
    providerRef: ["provider_ref", "providerRef", "message_id", "id", "data.id", "data.message_id"],
    kode: ["error.code", "code", "error_code"],
    retryable: ["error.retryable", "retryable"],
    pesan: ["error.message", "message", "error"],
  },
  status: {
    state: ["state", "status", "data.status"],
    providerRef: ["provider_ref", "providerRef", "message_id", "data.message_id", "data.id"],
    evidenceKey: ["evidence_key", "evidenceKey", "event_id", "data.event_id"],
    ditemukan: ["found", "data.found"],
  },
  webhook: {
    eventKey: ["event_key", "eventKey", "event_id", "id", "data.id"],
    kind: ["event", "type", "status", "data.status"],
    providerRef: ["provider_ref", "providerRef", "message_id", "data.message_id"],
    occurredAt: ["occurred_at", "timestamp", "created_at", "data.timestamp"],
    from: ["from", "sender", "data.from"],
    teks: ["text", "message", "data.text"],
    idempotencyKey: ["idempotency_key", "idempotencyKey", "reference", "data.reference"],
  },
  nilaiStatus: {
    accepted: "accepted", queued: "accepted", sent: "accepted", delivered: "delivered", read: "read", replied: "replied", reply: "replied", failed: "failed", error: "failed",
    inbound: "inbound", "message.received": "inbound", incoming: "inbound",
  },
  header: { tandaTangan: ["x-woowa-signature", "x-signature", "x-hub-signature-256"] },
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
const pertama = (o: unknown, jalur: string[]): { jalur: string; nilai: unknown } | null => {
  for (const j of jalur) {
    const v = ambil(o, j);
    if (ada(v)) return { jalur: j, nilai: v };
  }
  return null;
};
const RE_ZONA = /(Z|[+-]\d{2}:?\d{2})$/i;

export function gabungPemetaan(sebagian: unknown): Pemetaan {
  const hasil: Pemetaan = structuredClone(PEMETAAN_BAWAAN);
  if (!isObj(sebagian)) return hasil;
  for (const grup of ["kirim", "status", "webhook", "header"] as const) {
    const g = sebagian[grup];
    if (!isObj(g)) continue;
    for (const [k, v] of Object.entries(g)) {
      const dest = hasil[grup] as unknown as Record<string, string[]>;
      if (!(k in dest)) throw new Error(`pemetaan.json: bidang ${grup}.${k} tidak dikenal`);
      dest[k] = typeof v === "string" ? [v] : Array.isArray(v) && v.every((x) => typeof x === "string") ? (v as string[]) : (() => { throw new Error(`pemetaan.json: ${grup}.${k} harus teks atau larik teks`); })();
    }
  }
  if (isObj(sebagian.nilaiStatus)) for (const [k, v] of Object.entries(sebagian.nilaiStatus)) if (typeof v === "string") hasil.nilaiStatus[k.toLowerCase()] = v;
  return hasil;
}

export type SendTurunan = { kind: "accepted"; providerRef: string } | { kind: "rejected"; retryable: boolean; code: string; retryableDitebak: boolean } | { kind: "ambigu" };

export function turunkanKirim(httpStatus: number | undefined, body: unknown, m: Pemetaan): SendTurunan {
  const ref = pertama(body, m.kirim.providerRef);
  const sukses = httpStatus === undefined ? ref !== null : httpStatus >= 200 && httpStatus < 300;
  if (sukses) return ref ? { kind: "accepted", providerRef: String(ref.nilai) } : { kind: "ambigu" };
  const kode = pertama(body, m.kirim.kode);
  if (!kode) return { kind: "ambigu" };
  const r = pertama(body, m.kirim.retryable);
  if (r && typeof r.nilai === "boolean") return { kind: "rejected", retryable: r.nilai, code: String(kode.nilai), retryableDitebak: false };
  const retryable = httpStatus === undefined ? false : httpStatus === 429 || httpStatus >= 500;
  return { kind: "rejected", retryable, code: String(kode.nilai), retryableDitebak: true };
}

const KANONIK = new Set<string>(EVIDENCE_KINDS);

function petaKind(nilai: unknown, m: Pemetaan): string | null {
  const s = String(nilai).toLowerCase();
  return m.nilaiStatus[s] ?? null;
}

export function cocokkanWoowa(sampelList: Sampel[], pemetaanMentah?: unknown): Laporan {
  const m = gabungPemetaan(pemetaanMentah);
  const p = new Pencatat();
  const sintetis = sampelList.some((s) => s.meta.sintetis === true);
  const n = { kirimOk: 0, kirimTolakTetap: 0, kirimTolakUlang: 0, kirimAmbigu: 0, kirimTimeout: 0, statusN: 0, statusNotFound: 0, statusDitebak: 0, hookEv: 0, hookInbound: 0, stop: 0, sigN: 0, sigOk: 0, tanpaProviderRef: 0, ditebak: 0 };
  const eventKeys = new Map<string, string[]>();
  const statusTerlihat = new Set<string>();
  let buktiIdempoten = false;
  let evidenceKeyAda = true;

  for (const s of sampelList) {
    const jenis = jenisSampel("woowa", s);
    if (!jenis || jenis === "api_order" || jenis === "api_list") { p.gagal("JENIS_TAK_DIKENAL", s.berkas, "bentuk berkas tidak dikenali sebagai kirim, status atau webhook (isi _meta.jenis)"); continue; }
    const http = typeof s.meta.http_status === "number" ? s.meta.http_status : undefined;
    const body = s.body;
    if (!isObj(body) && !(jenis === "kirim" && s.meta.timeout === true)) { p.gagal("BENTUK", s.berkas, "isi bukan objek JSON"); continue; }

    if (jenis === "kirim") {
      if (s.meta.timeout === true) { n.kirimTimeout++; if (typeof s.meta.bukti_idempoten === "string" && s.meta.bukti_idempoten.trim().length >= 10) buktiIdempoten = true; p.info("KIRIM_TIMEOUT", s.berkas, "sampel timeout: aplikasi memperlakukan sebagai unknown dan tidak mengirim ulang buta"); continue; }
      if (http === undefined) p.peringatan("HTTP_STATUS", s.berkas, "_meta.http_status tidak ada; keberhasilan hanya ditebak dari ada/tidaknya id pesan");
      const r = turunkanKirim(http, body, m);
      if (r.kind === "accepted") { n.kirimOk++; }
      else if (r.kind === "rejected") {
        if (r.retryable) n.kirimTolakUlang++; else n.kirimTolakTetap++;
        if (r.retryableDitebak) { n.ditebak++; p.peringatan("RETRYABLE_DITEBAK", s.berkas, `penolakan ${r.code}: tidak ada bidang retryable, diturunkan dari status HTTP (${http ?? "?"}). Pastikan arti kode ini dengan WooWa karena salah baca = kirim ganda atau pesan hilang`); }
      } else {
        n.kirimAmbigu++;
        p.gagal("KIRIM_AMBIGU", s.berkas, http !== undefined && http >= 200 && http < 300 ? "respons sukses tanpa id pesan penyedia di jalur mana pun; tidak bisa dibuktikan diterima, harus diperlakukan unknown" : "respons gagal tanpa kode galat yang dikenali; tidak bisa menentukan ditolak atau tidak");
      }
      if (isObj(body) && http !== undefined && http >= 200 && http < 300 && pertama(body, ["success", "ok"])?.nilai === false) p.gagal("KIRIM_KONTRADIKSI", s.berkas, "HTTP 2xx tetapi badan menyatakan gagal; keberhasilan tidak boleh dibaca dari kode HTTP saja");
    } else if (jenis === "status") {
      n.statusN++;
      const f = pertama(body, m.status.ditemukan);
      if (http === 404 || (f && f.nilai === false)) { n.statusNotFound++; continue; }
      const st = pertama(body, m.status.state);
      if (!st) { p.gagal("STATUS_STATE", s.berkas, "tidak ada bidang status di jalur mana pun"); continue; }
      const kind = petaKind(st.nilai, m);
      if (!kind || !KANONIK.has(kind)) p.gagal("STATUS_TAK_DIKENAL", s.berkas, `${st.jalur}="${String(st.nilai).toLowerCase()}" tidak dipetakan ke ${EVIDENCE_KINDS.join("/")}; tambahkan di pemetaan.json (nilaiStatus) atau tolak sebagai unknown`);
      else statusTerlihat.add(kind);
      if (!pertama(body, m.status.providerRef)) p.gagal("STATUS_PROVIDER_REF", s.berkas, "tidak ada id pesan penyedia pada hasil status");
      if (!pertama(body, m.status.evidenceKey)) { evidenceKeyAda = false; p.peringatan("STATUS_EVIDENCE_KEY", s.berkas, "tidak ada penanda unik bukti; duplikat bukti hanya bisa dibedakan lewat ref+status (U22 lebih lemah)"); }
    } else {
      // webhook
      const kd = pertama(body, m.webhook.kind);
      if (!kd) { p.gagal("WEBHOOK_KIND", s.berkas, "tidak ada bidang jenis/status event di jalur mana pun"); continue; }
      const kind = petaKind(kd.nilai, m);
      if (!kind) { p.gagal("WEBHOOK_KIND", s.berkas, `${kd.jalur}="${String(kd.nilai).toLowerCase()}" tidak dipetakan; tambahkan di pemetaan.json (nilaiStatus)`); continue; }
      const masuk = kind === "inbound";
      if (!masuk && !KANONIK.has(kind)) { p.gagal("WEBHOOK_KIND", s.berkas, `kind "${kind}" bukan bukti kanonik`); continue; }
      const ek = pertama(body, m.webhook.eventKey);
      if (!ek) p.gagal("WEBHOOK_EVENT_KEY", s.berkas, "tidak ada kunci unik event; callback ganda tidak bisa dicatat sekali (U22)");
      else { const a = eventKeys.get(String(ek.nilai)) ?? []; a.push(JSON.stringify(body)); eventKeys.set(String(ek.nilai), a); }
      const at = pertama(body, m.webhook.occurredAt);
      if (!at) p.gagal("WEBHOOK_WAKTU", s.berkas, "tidak ada waktu kejadian");
      else if (typeof at.nilai !== "string" || !RE_ZONA.test(at.nilai.trim()) || Number.isNaN(new Date(at.nilai.trim()).getTime())) p.gagal("WEBHOOK_WAKTU", s.berkas, `${at.jalur}: bukan ISO-8601 dengan zona (epoch atau tanpa zona ditolak; aplikasi tidak menebak)`);
      if (masuk) {
        n.hookInbound++;
        const from = pertama(body, m.webhook.from);
        if (!from) p.gagal("WEBHOOK_PENGIRIM", s.berkas, "balasan masuk tanpa nomor pengirim; STOP tidak bisa diterapkan ke penerima");
        else if (!normalizePhoneId(String(from.nilai))) p.gagal("WEBHOOK_PENGIRIM", s.berkas, `${from.jalur}: bukan nomor Indonesia yang bisa dinormalisasi (dua format nomor yang sama harus jadi satu penerima)`);
        const tk = pertama(body, m.webhook.teks);
        if (!tk) p.peringatan("WEBHOOK_TEKS", s.berkas, "balasan masuk tanpa teks; kata STOP tidak bisa dikenali");
        else if (typeof tk.nilai === "string" && isStopKeyword(tk.nilai)) n.stop++;
      } else {
        n.hookEv++;
        if (!pertama(body, m.webhook.providerRef)) { n.tanpaProviderRef++; p.gagal("WEBHOOK_PROVIDER_REF", s.berkas, "bukti status tanpa id pesan penyedia; tidak bisa dikaitkan ke pesan (tetap unknown)"); }
        if (!pertama(body, m.webhook.idempotencyKey)) p.info("WEBHOOK_IDEMPOTENCY", s.berkas, "tidak ada kunci idempotensi kita di callback; pengaitan memakai id pesan penyedia");
      }
      const h = s.meta.headers;
      if (h) {
        n.sigN++;
        const nm = Object.keys(h).find((x) => m.header.tandaTangan.includes(x.toLowerCase()));
        if (!nm) p.gagal("TANDA_TANGAN_HEADER", s.berkas, `tidak ada header tanda tangan dikenal (${m.header.tandaTangan.join(", ")}). Header yang ada: ${Object.keys(h).join(", ") || "(kosong)"}`);
        else if (!/^(sha256=)?([0-9a-f]{64}|[A-Za-z0-9+/]{43}=)$/i.test(String(h[nm]).trim())) p.gagal("TANDA_TANGAN_BENTUK", s.berkas, `bentuk nilai ${nm.toLowerCase()} bukan HMAC-SHA256 hex/base64`);
        else n.sigOk++;
      }
    }
  }
  for (const [, isi] of eventKeys) {
    if (isi.length > 1 && !isi.every((x) => x === isi[0])) p.gagal("EVENT_KEY_BEDA_ISI", "(webhook)", "satu kunci event berisi payload berbeda; tidak aman sebagai kunci dedup");
  }
  const duplikat = [...eventKeys.values()].filter((v) => v.length > 1).length;
  const gagalK = (aw: string[]) => p.temuan.some((t) => t.tingkat === "gagal" && aw.some((a) => t.kode.startsWith(a)));
  const kr: Kriteria[] = [];
  const kirimTotal = n.kirimOk + n.kirimTolakTetap + n.kirimTolakUlang + n.kirimAmbigu;
  kr.push(
    kirimTotal === 0
      ? { id: "W1", uji: "U03", nama: "Respons kirim dapat dipetakan ke diterima/ditolak", status: "belum_terbukti", dasar: "tidak ada sampel kirim" }
      : gagalK(["KIRIM"])
        ? { id: "W1", uji: "U03", nama: "Respons kirim dapat dipetakan ke diterima/ditolak", status: "gagal", dasar: "ada respons yang tak bisa ditentukan diterima atau ditolak" }
        : n.kirimOk && (n.kirimTolakTetap || n.kirimTolakUlang)
          ? { id: "W1", uji: "U03", nama: "Respons kirim dapat dipetakan ke diterima/ditolak", status: "lulus", dasar: `${n.kirimOk} diterima (id pesan ada), ${n.kirimTolakTetap} ditolak tetap, ${n.kirimTolakUlang} ditolak bisa diulang` }
          : { id: "W1", uji: "U03", nama: "Respons kirim dapat dipetakan ke diterima/ditolak", status: "belum_terbukti", dasar: "sampel hanya salah satu sisi; sertakan satu respons diterima dan satu respons ditolak" },
    n.kirimAmbigu
      ? { id: "W2", uji: "U05", nama: "Timeout dan respons ambigu berstatus unknown tanpa kirim ulang buta", status: "gagal", dasar: "ada respons ambigu: adaptor tidak boleh menganggapnya diterima" }
      : n.kirimTimeout && buktiIdempoten
        ? { id: "W2", uji: "U05", nama: "Timeout dan respons ambigu berstatus unknown tanpa kirim ulang buta", status: "lulus", dasar: "sampel timeout disertai bukti idempotensi/pencarian dari WooWa (_meta.bukti_idempoten). Perilaku aplikasi (unknown, nol kirim ulang) sudah diuji lokal" }
        : { id: "W2", uji: "U05", nama: "Timeout dan respons ambigu berstatus unknown tanpa kirim ulang buta", status: "belum_terbukti", dasar: "timeout tidak bisa dibuktikan dari respons. Perlu jawaban tertulis WooWa: apakah kirim idempoten dan adakah pencarian berdasar kunci kita (menentukan authoritativeLookup). Catat jawabannya di _meta.bukti_idempoten pada sampel kirim-timeout" },
    n.statusN === 0
      ? { id: "W3", uji: "U22", nama: "Pencarian status berbentuk kanonik", status: "belum_terbukti", dasar: "tidak ada sampel status" }
      : gagalK(["STATUS"])
        ? { id: "W3", uji: "U22", nama: "Pencarian status berbentuk kanonik", status: "gagal", dasar: "status tak dikenal atau bidang wajib hilang" }
        : n.statusNotFound
          ? { id: "W3", uji: "U22", nama: "Pencarian status berbentuk kanonik", status: "lulus", dasar: `${n.statusN} sampel status, termasuk ${n.statusNotFound} tidak ditemukan; nilai status terlihat: ${[...statusTerlihat].sort().join(", ") || "-"}${evidenceKeyAda ? "" : " (tanpa kunci bukti)"}` }
          : { id: "W3", uji: "U22", nama: "Pencarian status berbentuk kanonik", status: "belum_terbukti", dasar: "belum ada sampel 'tidak ditemukan'; tanpanya tidak jelas apakah not_found berarti pasti belum diterima" },
    n.hookEv + n.hookInbound === 0
      ? { id: "W4", uji: "U22", nama: "Webhook bukti: kunci unik, kind kanonik, waktu ber-zona", status: "belum_terbukti", dasar: "tidak ada sampel webhook" }
      : gagalK(["WEBHOOK", "EVENT_KEY"])
        ? { id: "W4", uji: "U22", nama: "Webhook bukti: kunci unik, kind kanonik, waktu ber-zona", status: "gagal", dasar: "ada selisih (lihat GAGAL)" }
        : duplikat
          ? { id: "W4", uji: "U22", nama: "Webhook bukti: kunci unik, kind kanonik, waktu ber-zona", status: "lulus", dasar: `${n.hookEv} bukti status dan ${n.hookInbound} balasan terbaca; ${duplikat} kunci muncul ulang dengan isi sama (callback ganda dicatat sekali)` }
          : { id: "W4", uji: "U22", nama: "Webhook bukti: kunci unik, kind kanonik, waktu ber-zona", status: "belum_terbukti", dasar: "bentuk cocok, tetapi belum ada callback ganda dalam sampel; sertakan satu callback yang terkirim dua kali bila WooWa melakukannya" },
    n.hookInbound === 0
      ? { id: "W5", uji: "U04", nama: "Balasan STOP terbaca dan nomor dinormalisasi", status: "belum_terbukti", dasar: "tidak ada sampel balasan masuk" }
      : gagalK(["WEBHOOK_PENGIRIM"])
        ? { id: "W5", uji: "U04", nama: "Balasan STOP terbaca dan nomor dinormalisasi", status: "gagal", dasar: "nomor pengirim tidak bisa dinormalisasi atau hilang" }
        : n.stop
          ? { id: "W5", uji: "U04", nama: "Balasan STOP terbaca dan nomor dinormalisasi", status: "lulus", dasar: `${n.stop} balasan STOP terbaca dengan nomor yang bisa dinormalisasi` }
          : { id: "W5", uji: "U04", nama: "Balasan STOP terbaca dan nomor dinormalisasi", status: "belum_terbukti", dasar: "ada balasan masuk, tetapi tidak satu pun berisi kata STOP; sertakan balasan 'STOP' sungguhan" },
    n.sigN === 0
      ? { id: "W6", uji: "U22", nama: "Bentuk tanda tangan webhook", status: "belum_terbukti", dasar: "tidak ada header di _meta.headers; sertakan header satu webhook. Bila WooWa tidak menyediakan tanda tangan, catat itu: webhook publik tidak boleh dibuka tanpa pengganti (rahasia di URL + daftar IP)" }
      : n.sigOk === n.sigN
        ? { id: "W6", uji: "U22", nama: "Bentuk tanda tangan webhook", status: "lulus", dasar: `${n.sigOk}/${n.sigN} header berbentuk HMAC-SHA256. Hanya bentuk; nilai tidak bisa diverifikasi dari sampel tersamar` }
        : { id: "W6", uji: "U22", nama: "Bentuk tanda tangan webhook", status: "gagal", dasar: `${n.sigN - n.sigOk} dari ${n.sigN} header tidak cocok` },
  );
  const catatan = [
    "Alat ini hanya membaca berkas lokal. Tidak ada panggilan ke WooWa, penyedia WhatsApp atau jaringan mana pun.",
    "Belum ada adaptor WooWa nyata di kode: kontrak pembanding adalah bentuk kanonik internal (SendResult, LookupResult, ProviderEvent). Selisih berarti pemetaan pemetaan.json atau adaptor yang nanti dibuat harus menanganinya.",
    "Tidak dapat dibuktikan dari sampel: apakah kirim idempoten, apakah pencarian status memakai kunci kita, perilaku timeout nyata. Ini pertanyaan untuk WooWa (lihat FASE0-SCALEV-WOOWA.md).",
  ];
  if (sintetis) catatan.push("Sampel bertanda sintetis ikut dibaca: hasilnya latihan alat, bukan bukti Fase 0.");
  return { sumber: "woowa", jumlahBerkas: sampelList.length, sintetis, temuan: p.temuan, kriteria: kr, catatan };
}
