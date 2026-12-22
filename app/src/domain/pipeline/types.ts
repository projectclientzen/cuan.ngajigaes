// Model alur pipeline CRM. Murni (tanpa I/O): dipakai server, simulasi dan UI.
// Aturan keras: konfigurasi bertipe dan terstruktur; tidak ada teks yang dievaluasi sebagai kode (ERD 10).

export const STEP_KINDS = ["trigger", "condition", "wait", "message", "task", "tag", "stage", "offer", "end"] as const;
export type StepKind = (typeof STEP_KINDS)[number];

export const STEP_KIND_LABEL: Record<StepKind, string> = {
  trigger: "Pemicu",
  condition: "Kondisi",
  wait: "Jeda",
  message: "WooWa",
  task: "Tugas CS",
  tag: "Tag",
  stage: "Tahap",
  offer: "Penawaran",
  end: "Akhir",
};

export const TRIGGER_EVENTS = ["order.created", "order.paid", "intent.abandoned", "access.granted", "contact.created", "message.replied"] as const;
export type TriggerEvent = (typeof TRIGGER_EVENTS)[number];

export const TRIGGER_LABEL: Record<TriggerEvent, string> = {
  "order.created": "Order dibuat",
  "order.paid": "Pembayaran sah",
  "intent.abandoned": "Checkout terhenti",
  "access.granted": "Akses produk aktif",
  "message.replied": "Pelanggan membalas WA",
  "contact.created": "Kontak masuk",
};

export const PORTS = ["next", "yes", "no", "unknown", "event", "timeout", "offered", "skipped"] as const;
export type Port = (typeof PORTS)[number];

export const PORT_LABEL: Record<Port, string> = {
  next: "Berikutnya",
  yes: "Ya",
  no: "Tidak",
  unknown: "Tidak pasti",
  event: "Jika terjadi",
  timeout: "Jika tenggat habis",
  offered: "Ditawarkan",
  skipped: "Dilewati",
};

export interface StepDef {
  /** Kunci stabil, dipetakan ke UUID internal saat disimpan. */
  step_key: string;
  kind: StepKind;
  label: string;
  x: number;
  y: number;
  config: Record<string, unknown>;
}

export interface EdgeDef {
  from: string;
  to: string;
  port: Port;
}

export interface Definition {
  steps: StepDef[];
  edges: EdgeDef[];
}

export const MAX_STEPS = 60;
/** Batas tunggu terpanjang: 30 hari (tidak ada timer tanpa batas). */
export const MAX_WAIT_MINUTES = 43_200;

// ---- Fakta dan aturan ----

export const FACT_FIELDS = [
  "order.payment_status",
  "order.amount",
  "intent.status",
  "contact.marketing_consent",
  "contact.owns_product",
  "contact.has_tag",
  "deal.stage",
  "time.hour_wib",
] as const;
export type FactField = (typeof FACT_FIELDS)[number];

export const FACT_LABEL: Record<FactField, string> = {
  "order.payment_status": "Status bayar order",
  "order.amount": "Nilai order",
  "intent.status": "Status checkout",
  "contact.marketing_consent": "Izin promosi",
  "contact.owns_product": "Memiliki produk (termasuk lewat bundel)",
  "contact.has_tag": "Punya tag",
  "deal.stage": "Tahap peluang",
  "time.hour_wib": "Jam (WIB)",
};

export type FactValue = string | number | boolean;
export type Fact = { state: "known"; value: FactValue } | { state: "unknown"; reason: string };

export const OPS = ["eq", "neq", "in", "gt", "gte", "lt", "lte", "is_true", "is_false"] as const;
export type Op = (typeof OPS)[number];

export const OP_LABEL: Record<Op, string> = {
  eq: "sama dengan",
  neq: "bukan",
  in: "salah satu dari",
  gt: "lebih dari",
  gte: "minimal",
  lt: "kurang dari",
  lte: "maksimal",
  is_true: "ya",
  is_false: "tidak",
};

export interface Rule {
  field: FactField;
  op: Op;
  /** Bergantung pada kolom: teks, angka, daftar (op in), ID produk (owns_product) atau tag (has_tag). */
  value?: FactValue | string[];
}

export type Tri = "true" | "false" | "unknown";

/** Sumber fakta sinkron untuk satu peserta pada satu saat. Implementasi: simulasi dan basis data. */
export interface Facts {
  get(field: FactField, arg?: string): Fact;
  /** Waktu acuan timer: order dibuat, aktivitas terakhir checkout. null bila tidak diketahui. */
  ref(name: "order_created" | "intent_activity"): Date | null;
}

// ---- Token dan efek ----

export type TokenStatus = "active" | "waiting" | "held" | "done" | "cancelled" | "failed";

export interface TokenState {
  stepKey: string;
  status: TokenStatus;
  /** Saat masuk blok saat ini. */
  enteredAt: Date;
  waitKind: "timer" | "event" | null;
  resumeAt: Date | null;
  waitKey: string | null;
  recheckCount: number;
  /** Kode hasil: PAID, OPT_OUT, ... atau outcome akhir (done|cancelled|needs_cs). */
  outcome: string | null;
}

export type Effect =
  | { type: "message"; stepKey: string; at: Date; purpose: string; template: { key: string; version: number }; variables: Record<string, string>; offerProductId?: string; expiresAt?: Date }
  | { type: "task"; stepKey: string; at: Date; title: string; kind: string; assignee: string; dueAt: Date }
  | { type: "tag"; stepKey: string; at: Date; tag: string; op: "add" | "remove" }
  | { type: "stage"; stepKey: string; at: Date; stage: string; reason: string | null; lossReason: string | null }
  | { type: "offer"; stepKey: string; at: Date; kind: "upsell" | "cross_sell"; sourceProductId: string; targetProductId: string; priority: number };

/** Satu kunjungan blok (menjadi baris flow_history). */
export interface Visit {
  stepKey: string;
  enteredAt: Date;
  leftAt: Date;
  /** passed | branch_yes | branch_no | branch_unknown | waited | woken | timeout | event | message_recorded | message_blocked | message_skipped | task_created | tag_set | stage_set | offer_created | offer_skipped | done | cancelled | held */
  result: string;
  /** Port keluaran yang dipakai (menentukan edge), null untuk blok akhir. */
  port: Port | null;
  toStepKey: string | null;
  reason: string | null;
  detail: Record<string, unknown>;
}

export interface Held {
  stepKey: string;
  at: Date;
  resumeAt: Date;
  reason: string;
  count: number;
}

export interface AdvanceResult {
  token: TokenState;
  visits: Visit[];
  effects: Effect[];
  /** Penahanan (data belum pasti) yang terjadi, untuk riwayat. */
  holds: Held[];
}

/** Kode alasan berhenti/menunggu; dipakai Pantau untuk menjelaskan keadaan peserta. */
export const REASON_LABEL: Record<string, string> = {
  PAID: "Sudah lunas sebelum pesan keluar; pengingat dibatalkan.",
  OPT_OUT: "Kontak meminta berhenti (STOP); pesan dibatalkan.",
  NO_CONSENT: "Belum ada izin promosi untuk tujuan ini; pesan tidak dikirim.",
  ALREADY_OWNED: "Produk tujuan sudah dimiliki (termasuk lewat bundel); penawaran dibatalkan.",
  RECOVERED: "Checkout sudah aktif lagi atau menjadi order; pemulihan dibatalkan.",
  UNKNOWN_STATUS: "Status belum pasti; ditahan dan diperiksa ulang.",
  UNCERTAIN_EXHAUSTED: "Status tetap belum pasti setelah pemeriksaan ulang; diserahkan ke CS.",
  PIPELINE_PAUSED: "Alur sedang dijeda; menunggu dilanjutkan.",
  PIPELINE_CANCELLED: "Sisa pekerjaan alur dibatalkan oleh pemilik.",
  PAST_TIME: "Dilewati: lewat waktu",
  TIMER: "Menunggu jeda selesai.",
  EVENT: "Menunggu kejadian sebelum tenggat.",
  WOKEN_PAID: "Jeda diakhiri lebih awal karena pembayaran terdeteksi.",
  WOKEN_OWNED: "Jeda diakhiri lebih awal karena produk tujuan sudah dimiliki.",
  done: "Selesai di blok akhir.",
  cancelled: "Dibatalkan di blok akhir.",
  needs_cs: "Diserahkan ke CS untuk ditangani.",
  MESSAGE_RECORDED: "Pesan dicatat (transport pengiriman belum aktif; tidak ada pesan keluar).",
  AFTER_SALES_CLOSED: "Kartu after-sales ditutup (refund, STOP atau dihentikan); sisa langkah dibatalkan.",
  AWAITING_REPLY: "Pelanggan membalas WA; alur menunggu tugas balas pelanggan selesai.",
};

export const reasonText = (code: string | null | undefined): string => (code ? (REASON_LABEL[code] ?? code) : "");
