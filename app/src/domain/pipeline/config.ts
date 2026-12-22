import { z } from "zod";
import { MESSAGE_PURPOSES, VARIABLE_BINDINGS } from "./messages";
import { FACT_FIELDS, MAX_WAIT_MINUTES, OPS, TRIGGER_EVENTS, type FactField, type Op, type Port, type StepDef, type StepKind } from "./types";

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, "harus berupa ID (UUID)");
/** Titik dua dipakai penanda webinar: webinar-hadir:<kode> / webinar-absen:<kode>. */
export const TAG_PATTERN = /^[a-z0-9][a-z0-9_:-]{0,39}$/;
const tag = z.string().regex(TAG_PATTERN, "tag memakai huruf kecil, angka, -, _ atau : (maks 40)");

// ---- Kolom dan operator yang sah per kolom ----
export const FIELD_OPS: Record<FactField, readonly Op[]> = {
  "order.payment_status": ["eq", "neq", "in"],
  "order.amount": ["eq", "gt", "gte", "lt", "lte"],
  "intent.status": ["eq", "neq", "in"],
  "contact.marketing_consent": ["eq", "neq"],
  "contact.owns_product": ["is_true", "is_false"],
  "contact.has_tag": ["is_true", "is_false"],
  "deal.stage": ["eq", "neq", "in"],
  "time.hour_wib": ["eq", "gt", "gte", "lt", "lte"],
};

export const FIELD_ENUM: Partial<Record<FactField, readonly string[]>> = {
  "order.payment_status": ["paid", "unpaid", "closed"],
  "intent.status": ["active", "abandoned", "completed", "expired"],
  "contact.marketing_consent": ["granted", "revoked", "none"],
  "deal.stage": ["prospek", "checkout_aktif", "checkout_terhenti", "menunggu_bayar", "menang", "hilang", "kandidat", "siap_ditawari", "ditawari", "berminat", "akses_aktif", "onboarding", "follow_up", "minta_testimoni", "selesai"],
};

const ruleSchema = z
  .object({
    field: z.enum(FACT_FIELDS),
    op: z.enum(OPS),
    value: z.union([z.string().max(80), z.number().finite(), z.boolean(), z.array(z.string().max(40)).max(10)]).optional(),
  })
  .superRefine((r, ctx) => {
    if (!FIELD_OPS[r.field].includes(r.op)) {
      ctx.addIssue({ code: "custom", message: `operator ${r.op} tidak berlaku untuk ${r.field}`, path: ["op"] });
      return;
    }
    const en = FIELD_ENUM[r.field];
    const bool = r.op === "is_true" || r.op === "is_false";
    if (r.field === "contact.owns_product") {
      if (typeof r.value !== "string" || !uuid.safeParse(r.value).success) ctx.addIssue({ code: "custom", message: "pilih produk", path: ["value"] });
    } else if (r.field === "contact.has_tag") {
      if (typeof r.value !== "string" || !tag.safeParse(r.value).success) ctx.addIssue({ code: "custom", message: "isi nama tag yang valid", path: ["value"] });
    } else if (r.field === "order.amount" || r.field === "time.hour_wib") {
      const max = r.field === "time.hour_wib" ? 23 : 1_000_000_000_000;
      if (typeof r.value !== "number" || r.value < 0 || r.value > max) ctx.addIssue({ code: "custom", message: "isi angka yang valid", path: ["value"] });
    } else if (en && !bool) {
      const vals = r.op === "in" ? r.value : [r.value];
      if (!Array.isArray(vals) || vals.length === 0 || !vals.every((v) => typeof v === "string" && en.includes(v))) {
        ctx.addIssue({ code: "custom", message: `nilai harus salah satu dari: ${en.join(", ")}`, path: ["value"] });
      }
    }
  });

const duration = z.object({
  amount: z.number().int().min(1),
  unit: z.enum(["minute", "hour", "day"]),
});
const UNIT_MIN = { minute: 1, hour: 60, day: 1440 } as const;
export const toMinutes = (d: { amount: number; unit: keyof typeof UNIT_MIN }): number => d.amount * UNIT_MIN[d.unit];
const bounded = (d: { amount: number; unit: keyof typeof UNIT_MIN }) => toMinutes(d) <= MAX_WAIT_MINUTES;
const BOUND_MSG = "durasi maksimal 30 hari (tidak ada timer tanpa batas)";

export const triggerConfig = z.object({
  event: z.enum(TRIGGER_EVENTS),
  product_ids: z.array(uuid).max(50).optional(),
});

export const conditionConfig = z.object({
  match: z.enum(["all", "any"]),
  rules: z.array(ruleSchema).min(1, "tambahkan minimal satu aturan").max(8),
  recheck: z.object({ minutes: z.number().int().min(1).max(1440), max: z.number().int().min(1).max(5) }).optional(),
});

export const waitConfig = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("duration"),
    amount: duration.shape.amount,
    unit: duration.shape.unit,
    reference: z.enum(["enter", "order_created", "intent_activity"]),
  }),
  z.object({ mode: z.literal("clock"), at: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "format jam HH:MM (WIB)") }),
  // Tanggal dan jam WIB tertentu (mis. jadwal webinar). Sudah lewat = langsung lanjut.
  // late_minutes menandai pesan tepat setelah jeda ini sebagai pengingat: tidak dikirim bila jadwalnya sudah lewat saat pelanggan sampai,
  // atau bila tertunda lebih dari sekian menit. Kosong = pesan tetap dikirim kapan pun (mis. rekaman sesudah acara).
  z.object({
    mode: z.literal("datetime"),
    at: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T([01]\d|2[0-3]):[0-5]\d$/, "isi tanggal dan jam (WIB)"),
    late_minutes: z.number().int().min(1, "batas terlambat minimal 1 menit").max(10_080).optional(),
  }),
  z.object({
    mode: z.literal("event"),
    event: z.enum(["order.paid"]),
    timeout: duration,
  }),
]);

export const messageConfig = z.object({
  connection: z.literal("woowa"),
  purpose: z.enum(MESSAGE_PURPOSES),
  template: z.object({ key: z.string().min(1, "pilih template"), version: z.number().int().min(1) }),
  variables: z.record(z.string().regex(/^[a-z_]+$/), z.enum(VARIABLE_BINDINGS)),
  /** Produk penawaran, untuk pemeriksaan wajib "sudah dimiliki" pada tujuan upsell/cross-sell. */
  offer_product_id: uuid.optional(),
});

export const taskConfig = z.object({
  title: z.string().trim().min(1).max(160),
  kind: z.enum(["follow_up", "payment_check", "consent_check", "other"]),
  /** UUID pengguna atau "deal_owner" (PIC peluang). */
  assignee_id: z.union([uuid, z.literal("deal_owner")]),
  due_minutes: z.number().int().min(1).max(MAX_WAIT_MINUTES),
});

export const tagConfig = z.object({ tag, op: z.enum(["add", "remove"]) });

export const MANUAL_STAGES = ["prospek", "checkout_aktif", "checkout_terhenti", "menunggu_bayar", "hilang", "kandidat", "siap_ditawari", "ditawari", "berminat", "akses_aktif", "onboarding", "follow_up", "minta_testimoni", "selesai"] as const;
export const DEAL_KIND_LABEL: Record<string, string> = { acquisition: "Akuisisi", upsell: "Upsell", cross_sell: "Cross-sell", after_sales: "After-sales" };

/** Tahap baku kartu after-sales (spesifikasi 4). `selesai` dan `hilang` menutup kartu. */
export const AFTER_SALES_STAGES = ["akses_aktif", "onboarding", "follow_up", "minta_testimoni", "kandidat", "selesai", "hilang"] as const;
const AFTER_SALES_ONLY: readonly string[] = ["akses_aktif", "onboarding", "follow_up", "minta_testimoni", "selesai"];
/** Tahap yang sah untuk jenis peluang (sama dengan constraint deals_stage_by_kind). */
export const stageAllowed = (kind: string, stage: string): boolean =>
  kind === "after_sales" ? (AFTER_SALES_STAGES as readonly string[]).includes(stage) : !AFTER_SALES_ONLY.includes(stage);
/** Alur after-sales: berpemicu akses aktif dan menggerakkan kartu lewat tahap after-sales. */
export const isAfterSalesDefinition = (def: { steps: readonly Pick<StepDef, "kind" | "config">[] }): boolean =>
  def.steps.some((s) => s.kind === "trigger" && (s.config as { event?: string }).event === "access.granted") &&
  def.steps.some((s) => s.kind === "stage" && AFTER_SALES_STAGES.includes((s.config as { stage?: string }).stage as never) && (s.config as { stage?: string }).stage !== "hilang");
export const stageConfig = z
  .object({
    stage: z.string(),
    reason: z.string().trim().max(200).optional(),
    loss_reason: z.string().trim().max(200).optional(),
  })
  .superRefine((c, ctx) => {
    if (c.stage === "menang") ctx.addIssue({ code: "custom", message: "tahap menang hanya berubah lewat bukti pembayaran", path: ["stage"] });
    else if (!(MANUAL_STAGES as readonly string[]).includes(c.stage)) ctx.addIssue({ code: "custom", message: "tahap tidak dikenal", path: ["stage"] });
    if (c.stage === "hilang" && !c.loss_reason) ctx.addIssue({ code: "custom", message: "isi alasan ditutup", path: ["loss_reason"] });
  });

export const offerConfig = z
  .object({
    kind: z.enum(["upsell", "cross_sell"]),
    source_product_id: uuid,
    target_product_id: uuid,
    priority: z.number().int().min(1).max(1000),
  })
  .refine((c) => c.source_product_id !== c.target_product_id, { message: "produk asal dan tujuan tidak boleh sama", path: ["target_product_id"] });

export const endConfig = z.object({ outcome: z.enum(["done", "cancelled", "needs_cs"]).default("done") });

const SCHEMAS: Record<StepKind, z.ZodType> = {
  trigger: triggerConfig,
  condition: conditionConfig,
  wait: waitConfig,
  message: messageConfig,
  task: taskConfig,
  tag: tagConfig,
  stage: stageConfig,
  offer: offerConfig,
  end: endConfig,
};

export type TriggerConfig = z.infer<typeof triggerConfig>;
export type ConditionConfig = z.infer<typeof conditionConfig>;
export type WaitConfig = z.infer<typeof waitConfig>;
export type MessageConfig = z.infer<typeof messageConfig>;
export type TaskConfig = z.infer<typeof taskConfig>;
export type TagConfig = z.infer<typeof tagConfig>;
export type StageConfig = z.infer<typeof stageConfig>;
export type OfferConfig = z.infer<typeof offerConfig>;
export type EndConfig = z.infer<typeof endConfig>;

export interface ConfigIssue {
  path: string;
  message: string;
}

export function parseConfig(kind: StepKind, config: unknown): { ok: true; value: Record<string, unknown> } | { ok: false; issues: ConfigIssue[] } {
  const r = SCHEMAS[kind].safeParse(config ?? {});
  if (r.success) {
    // Kunci tak dikenal ditolak agar tidak ada data bebas di konfigurasi.
    return { ok: true, value: r.data as Record<string, unknown> };
  }
  return { ok: false, issues: r.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })) };
}

/** Pemeriksaan tambahan yang bergantung pada nilai (durasi bersatuan, batas waktu). */
export function waitIssues(cfg: WaitConfig): ConfigIssue[] {
  if (cfg.mode === "duration" && !bounded(cfg)) return [{ path: "amount", message: BOUND_MSG }];
  if (cfg.mode === "event" && !bounded(cfg.timeout)) return [{ path: "timeout.amount", message: BOUND_MSG }];
  return [];
}

/** Port keluaran yang harus tersambung untuk satu blok. Bergantung pada jenis dan, untuk jeda, pada mode. */
export function portsOf(step: Pick<StepDef, "kind" | "config">): Port[] {
  switch (step.kind) {
    case "trigger":
    case "message":
    case "task":
    case "tag":
    case "stage":
      return ["next"];
    case "condition":
      return ["yes", "no", "unknown"];
    case "wait":
      return (step.config as { mode?: string }).mode === "event" ? ["event", "timeout"] : ["next"];
    case "offer":
      return ["offered", "skipped"];
    case "end":
      return [];
  }
}

/** Nilai awal konfigurasi saat blok baru ditambahkan di editor. */
export function defaultConfig(kind: StepKind): Record<string, unknown> {
  switch (kind) {
    case "trigger":
      return { event: "order.created" };
    case "condition":
      return { match: "all", rules: [{ field: "order.payment_status", op: "eq", value: "unpaid" }], recheck: { minutes: 15, max: 3 } };
    case "wait":
      return { mode: "duration", amount: 60, unit: "minute", reference: "enter" };
    case "message":
      return { connection: "woowa", purpose: "payment_reminder", template: { key: "pengingat_bayar", version: 1 }, variables: { nama: "contact.first_name", order: "order.external_id", nominal: "order.amount", tautan: "order.pay_url" } };
    case "task":
      return { title: "Tindak lanjuti pelanggan", kind: "follow_up", assignee_id: "deal_owner", due_minutes: 60 };
    case "tag":
      return { tag: "perlu-tindak-lanjut", op: "add" };
    case "stage":
      return { stage: "menunggu_bayar" };
    case "offer":
      return { kind: "upsell", source_product_id: "", target_product_id: "", priority: 100 };
    case "end":
      return { outcome: "done" };
  }
}

export const DEFAULT_LABEL: Record<StepKind, string> = {
  trigger: "Order dibuat",
  condition: "Belum lunas?",
  wait: "Tunggu 60 menit",
  message: "Kirim pengingat bayar",
  task: "Hubungi pelanggan",
  tag: "Beri tag",
  stage: "Ubah tahap",
  offer: "Buat penawaran",
  end: "Selesai",
};
