// Retensi data pribadi (PRD 18, Fase A3). Daftar jenis data, nilai USULAN masa simpan dan batas bawah yang dijaga server.
// Semua angka adalah usulan agen: pemilik belum memutuskan (B4). Domain murni, tanpa I/O.
import { z } from "zod";
import { AWAITING_OWNER } from "./alerts";

export { AWAITING_OWNER };

export const RETENTION_KINDS = [
  "webhook_payload",
  "inbox_rows",
  "live_payload",
  "message_history",
  "inactive_phone",
  "audit_log",
  "export_files",
  "job_history",
  "alert_history",
] as const;
export type RetentionKind = (typeof RETENTION_KINDS)[number];

export interface RetentionSpec {
  kind: RetentionKind;
  label: string;
  /** Apa yang terjadi pada data lewat masa simpan. */
  what: string;
  action: "hapus" | "samarkan";
  /** Usulan (hari), menunggu keputusan pemilik. */
  proposed_days: number;
  /** Batas bawah yang ditolak server bila dilanggar (menjaga idempotensi, SSE dan bukti). */
  min_days: number;
}

export const RETENTION_SPECS: Record<RetentionKind, RetentionSpec> = {
  webhook_payload: {
    kind: "webhook_payload",
    label: "Event webhook mentah",
    what: "Isi payload event Scalev dan WooWa yang sudah selesai diganti penanda. Baris, hash dan status tetap ada sehingga event ulang tidak diproses dua kali.",
    action: "samarkan",
    proposed_days: 30,
    min_days: 7,
  },
  inbox_rows: {
    kind: "inbox_rows",
    label: "Baris inbox event selesai",
    what: "Baris event_inbox berstatus selesai (diterapkan, diabaikan, karantina) dihapus. Setelah ini event yang sama bisa diproses lagi bila dikirim ulang oleh penyedia.",
    action: "hapus",
    proposed_days: 365,
    min_days: 90,
  },
  live_payload: {
    kind: "live_payload",
    label: "Payload live (SSE)",
    what: "Baris change_outbox yang dipakai aliran pembaruan langsung. Klien yang tertinggal lebih lama dari ini menerima resync.",
    action: "hapus",
    proposed_days: 7,
    min_days: 3,
  },
  message_history: {
    kind: "message_history",
    label: "Riwayat pesan",
    what: "Pesan keluar yang sudah selesai (dikirim, diblokir, gagal, batal) beserta bukti dan percobaannya, serta jejak balasan masuk (tanpa isi). Bukti opt-out dan daftar blokir nomor tidak pernah dihapus.",
    action: "hapus",
    proposed_days: 365,
    min_days: 30,
  },
  inactive_phone: {
    kind: "inactive_phone",
    label: "Nomor telepon kontak tidak aktif",
    what: "Nilai nomor (terenkripsi) kontak tanpa order, pesan atau aktivitas dikosongkan. Hash nomor tetap ada, jadi nomor yang opt-out tetap terblokir.",
    action: "samarkan",
    proposed_days: 730,
    min_days: 180,
  },
  audit_log: {
    kind: "audit_log",
    label: "Log audit",
    what: "Catatan audit lebih tua dihapus. Catatan retensi dan permintaan data pelanggan dikecualikan.",
    action: "hapus",
    proposed_days: 730,
    min_days: 365,
  },
  export_files: {
    kind: "export_files",
    label: "Berkas ekspor",
    what: "Berkas ekspor yang tersimpan di EXPORT_DIR. Saat ini ekspor CSV dialirkan ke pengguna dan tidak disimpan, jadi jenis ini hanya berlaku bila folder itu dipakai.",
    action: "hapus",
    proposed_days: 7,
    min_days: 1,
  },
  job_history: {
    kind: "job_history",
    label: "Riwayat pekerjaan antrean",
    what: "Pekerjaan antrean yang selesai atau mati. Pekerjaan yang masih antre atau berjalan tidak disentuh.",
    action: "hapus",
    proposed_days: 30,
    min_days: 7,
  },
  alert_history: {
    kind: "alert_history",
    label: "Riwayat alarm",
    what: "Riwayat alarm dan status alarm yang sudah pulih.",
    action: "hapus",
    proposed_days: 180,
    min_days: 30,
  },
};

export type RetentionDays = Record<RetentionKind, number>;

/** USULAN masa simpan, menunggu keputusan pemilik (B4). */
export const PROPOSED_RETENTION: RetentionDays = Object.fromEntries(RETENTION_KINDS.map((k) => [k, RETENTION_SPECS[k].proposed_days])) as RetentionDays;

export const retentionPolicySchema = z
  .object(Object.fromEntries(RETENTION_KINDS.map((k) => [k, z.number().int().min(RETENTION_SPECS[k].min_days, `Minimal ${RETENTION_SPECS[k].min_days} hari`).max(3650)])) as Record<RetentionKind, z.ZodNumber>)
  .strict();

/** Tanggal batas: data lebih tua dari ini terkena. */
export const cutoffFor = (now: Date, days: number): Date => new Date(now.getTime() - days * 86_400_000);

/** Kunci dan waktu jalan pembersih harian: 20.00 UTC = 03.00 WIB pada hari UTC `now` (atau besok bila sudah lewat). */
export function scheduleSlot(now: Date): { key: string; runAt: Date } {
  const runAt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 20, 0, 0, 0));
  const day = runAt.toISOString().slice(0, 10);
  // Sebelum 20.00 UTC: kunci hari ini dan jalan 20.00 UTC. Sesudahnya: kunci yang sama (sudah dijadwalkan) tidak diganda.
  return { key: day, runAt };
}

export const ERASE_REASON_MIN = 10;
export const erasureRequestSchema = z
  .object({
    contact_id: z.string().min(1),
    kind: z.enum(["erase", "correct"]),
    /** Alasan wajib dan masuk audit. Jangan menulis nomor atau data pribadi di sini. */
    reason: z.string().trim().min(ERASE_REASON_MIN, `Alasan minimal ${ERASE_REASON_MIN} karakter`).max(500),
    /** Hanya untuk kind=correct. */
    display_name: z.string().trim().min(1).max(120).optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.kind === "correct" && !v.display_name) ctx.addIssue({ code: "custom", path: ["display_name"], message: "Koreksi butuh nama baru." });
    if (v.kind === "erase" && v.display_name) ctx.addIssue({ code: "custom", path: ["display_name"], message: "Penghapusan tidak memakai nama baru." });
  });
export type ErasureRequest = z.infer<typeof erasureRequestSchema>;

export const ERASED_NAME = "Pelanggan dihapus";
