// Tipe bersama untuk transport WooWa tiruan, broadcast dan pengendali kirim (PRD 11 dan 12, ERD 5).

export const BROADCAST_MODES = ["simulation", "internal_test", "production"] as const;
export type BroadcastMode = (typeof BROADCAST_MODES)[number];
export const MODE_LABEL: Record<BroadcastMode, string> = { simulation: "Simulasi", internal_test: "Uji internal", production: "Produksi" };

export const BROADCAST_STATUSES = ["draft", "approved", "scheduled", "running", "paused", "completed", "cancelled"] as const;
export type BroadcastStatus = (typeof BROADCAST_STATUSES)[number];
export const BROADCAST_STATUS_LABEL: Record<BroadcastStatus, string> = {
  draft: "Draf",
  approved: "Disetujui",
  scheduled: "Terjadwal",
  running: "Berjalan",
  paused: "Dijeda",
  completed: "Selesai",
  cancelled: "Dibatalkan",
};

export const MESSAGE_SOURCES = ["broadcast", "flow", "postpurchase", "peta"] as const;
export type MessageSource = (typeof MESSAGE_SOURCES)[number];

/** Tujuan pesan. Tujuan P5 (alur) ditambah pascapembelian dan promo satu kali (broadcast). */
export const OUTBOUND_PURPOSES = ["payment_reminder", "checkout_recovery", "upsell", "cross_sell", "info", "post_purchase", "promo"] as const;
export type OutboundPurpose = (typeof OUTBOUND_PURPOSES)[number];

/** Promosi wajib berizin aktif. Pengingat bayar, informasi dan pascapembelian hanya diblokir bila izin dicabut/STOP. */
export const isMarketing = (p: OutboundPurpose): boolean => p === "upsell" || p === "cross_sell" || p === "promo";

/** Urutan prioritas pengiriman ke nomor yang sama (PRD 12): pengingat bayar mengalahkan pemulihan checkout, satu penawaran relevan mengalahkan promosi massal. */
export const PURPOSE_PRIORITY: Record<OutboundPurpose, number> = {
  payment_reminder: 1,
  post_purchase: 2,
  checkout_recovery: 3,
  upsell: 4,
  cross_sell: 4,
  info: 5,
  promo: 6,
};

/**
 * queued = menunggu (terjadwal, masuk antrean atau ditahan; lihat not_before dan hold_code), sending = permintaan sedang berjalan,
 * accepted = diterima penyedia (bukan sampai), unknown = hasil permintaan belum diketahui,
 * delivered/read/replied = hanya dengan bukti callback, blocked = dibatalkan pemeriksaan terakhir, failed = gagal pasti, cancelled = dibatalkan petugas.
 */
export const MESSAGE_STATUSES = ["queued", "sending", "accepted", "unknown", "delivered", "read", "replied", "blocked", "failed", "cancelled"] as const;
export type MessageStatus = (typeof MESSAGE_STATUSES)[number];
export const MESSAGE_STATUS_LABEL: Record<MessageStatus, string> = {
  queued: "Masuk antrean",
  sending: "Sedang dikirim",
  accepted: "Diterima penyedia",
  unknown: "Belum diketahui",
  delivered: "Sampai",
  read: "Dibaca",
  replied: "Dibalas",
  blocked: "Diblokir",
  failed: "Gagal",
  cancelled: "Dibatalkan",
};

/** Status yang berarti permintaan ke penyedia pernah dikirim (dihitung pada batas frekuensi dan kuota). */
export const SENT_STATUSES: readonly MessageStatus[] = ["sending", "accepted", "unknown", "delivered", "read", "replied"];
export const TERMINAL_STATUSES: readonly MessageStatus[] = ["delivered", "read", "replied", "blocked", "failed", "cancelled"];
/** Pesan yang masih bisa dibatalkan tanpa ragu (belum ada permintaan keluar). */
export const PRESEND_STATUSES: readonly MessageStatus[] = ["queued"];

export const EXCLUSION_REASONS = ["invalid_contact", "opt_out", "duplicate", "no_consent", "already_owned", "frequency_limit", "irrelevant"] as const;
export type ExclusionReason = (typeof EXCLUSION_REASONS)[number];
export const EXCLUSION_LABEL: Record<ExclusionReason, string> = {
  invalid_contact: "Kontak tidak valid",
  opt_out: "Opt-out atau STOP",
  duplicate: "Nomor ganda",
  no_consent: "Izin kosong",
  already_owned: "Produk sudah dimiliki",
  frequency_limit: "Batas frekuensi",
  irrelevant: "Tidak relevan",
};

/** Kode alasan keputusan kirim (blocked/held), untuk tampilan dan audit. Tanpa PII. */
export const CODE_LABEL: Record<string, string> = {
  OPT_OUT: "Penerima berhenti (STOP) atau izin dicabut",
  NO_CONSENT: "Izin promosi tidak ada",
  PAID: "Pesanan sudah lunas",
  ORDER_CLOSED: "Pesanan sudah ditutup",
  RECOVERED: "Checkout sudah selesai",
  ALREADY_OWNED: "Produk sudah dimiliki",
  LINK_INVALID: "Tautan wajib tidak valid atau kedaluwarsa",
  VERSION_CHANGED: "Isi berubah setelah persetujuan",
  TEMPLATE_RETIRED: "Template tidak lagi disetujui",
  EXPIRED: "Melewati batas waktu",
  FREQUENCY_LIMIT: "Melewati batas frekuensi per nomor",
  OFFER_CLOSED: "Tawaran sudah ditutup",
  AFTER_SALES_CLOSED: "Kartu after-sales sudah ditutup",
  PIPELINE_CANCELLED: "Alur dibatalkan",
  NOT_ALLOWED_TEST: "Nomor bukan daftar uji internal",
  BROADCAST_CANCELLED: "Broadcast dibatalkan",
  EMERGENCY_CANCELLED: "Henti darurat",
  OPERATOR_CANCELLED: "Dibatalkan petugas",
  UNCERTAIN_EXHAUSTED: "Status tidak pasti terlalu lama",
  RETRIES_EXHAUSTED: "Percobaan ulang habis",
  PERMANENT_REJECT: "Ditolak penyedia",
  GATE_EXHAUSTED: "Ditolak pengirim berulang kali",
  PAYMENT_UNVERIFIED: "Pembayaran belum terverifikasi",
  UNKNOWN_STATUS: "Status belum pasti",
  OUTSIDE_WINDOW: "Di luar jam kirim",
  EVENT_REMINDER_LIMIT: "Batas pengingat per acara tercapai",
  OWNER_NOT_SENT: "Pemilik menyatakan tidak terkirim",
  STALE_AFTER_HALT: "Antrean lama dibatalkan saat pengiriman dibuka kembali",
  DAILY_QUOTA: "Kuota harian pengirim habis",
  SEND_DISABLED: "Pengiriman produksi dimatikan",
  SIMULATION_ONLY: "Pesan simulasi, tidak dikirim sungguhan",
  EMERGENCY_STOP: "Henti darurat aktif",
  PAUSED: "Dijeda",
  TRANSPORT_DOWN: "Sesi pengirim tidak siap",
  TIMEOUT_UNKNOWN: "Hasil permintaan belum diketahui",
};
export const codeLabel = (code: string | null | undefined): string => (code ? (CODE_LABEL[code] ?? code) : "");

/** Jenis bukti dari penyedia (callback atau pemeriksaan status). */
export const EVIDENCE_KINDS = ["accepted", "delivered", "read", "replied", "failed"] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];
