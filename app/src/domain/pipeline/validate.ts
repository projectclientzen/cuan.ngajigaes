import { z } from "zod";
import {
  conditionConfig,
  parseConfig,
  portsOf,
  waitIssues,
  type ConditionConfig,
  type MessageConfig,
  type WaitConfig,
} from "./config";
import { MESSAGE_PURPOSES, findTemplate, isMarketingPurpose } from "./messages";
import { MAX_STEPS, PORTS, PORT_LABEL, STEP_KINDS, STEP_KIND_LABEL, type Definition, type FactField, type Port, type StepDef } from "./types";

export interface Issue {
  code: string;
  level: "error" | "warning";
  step_key: string | null;
  port: Port | null;
  message: string;
}

// ---- Bentuk muatan draf (batas API). Isi konfigurasi baru diperiksa saat validasi/aktivasi. ----

export const stepKeySchema = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, "step_key memakai huruf kecil, angka dan _ (maks 40, diawali huruf)");

export const stepSchema = z.object({
  step_key: stepKeySchema,
  kind: z.enum(STEP_KINDS),
  label: z.string().trim().min(1, "nama blok wajib diisi").max(80, "nama blok maksimal 80 karakter"),
  x: z.number().int().min(-20000).max(20000),
  y: z.number().int().min(-20000).max(20000),
  config: z.record(z.string(), z.unknown()).refine((c) => JSON.stringify(c).length <= 4000, "konfigurasi terlalu besar"),
});

export const edgeSchema = z.object({
  from: stepKeySchema,
  to: stepKeySchema,
  port: z.enum(PORTS),
});

export const definitionSchema = z
  .object({
    steps: z.array(stepSchema).max(MAX_STEPS, `maksimal ${MAX_STEPS} blok`),
    edges: z.array(edgeSchema).max(MAX_STEPS * 3),
  })
  .superRefine((d, ctx) => {
    const keys = new Set<string>();
    for (const [i, s] of d.steps.entries()) {
      if (keys.has(s.step_key)) ctx.addIssue({ code: "custom", message: `step_key ganda: ${s.step_key}`, path: ["steps", i, "step_key"] });
      keys.add(s.step_key);
    }
    const seen = new Set<string>();
    for (const [i, e] of d.edges.entries()) {
      if (!keys.has(e.from)) ctx.addIssue({ code: "custom", message: `garis berasal dari blok yang tidak ada: ${e.from}`, path: ["edges", i, "from"] });
      if (!keys.has(e.to)) ctx.addIssue({ code: "custom", message: `garis menuju blok yang tidak ada: ${e.to}`, path: ["edges", i, "to"] });
      if (e.from === e.to) ctx.addIssue({ code: "custom", message: "garis tidak boleh menuju blok yang sama", path: ["edges", i, "to"] });
      const k = `${e.from}:${e.port}`;
      if (seen.has(k)) ctx.addIssue({ code: "custom", message: `port ${e.port} pada ${e.from} hanya boleh punya satu tujuan`, path: ["edges", i, "port"] });
      seen.add(k);
    }
  });

// ---- Validasi semantik (aktivasi dan tombol Periksa) ----

/** Kolom fakta yang tersedia menurut pemicu; selebihnya selalu "belum pasti". */
const FACTS_BY_TRIGGER: Record<string, readonly FactField[]> = {
  "order.created": ["order.payment_status", "order.amount", "contact.marketing_consent", "contact.owns_product", "contact.has_tag", "deal.stage", "time.hour_wib"],
  "order.paid": ["order.payment_status", "order.amount", "contact.marketing_consent", "contact.owns_product", "contact.has_tag", "deal.stage", "time.hour_wib"],
  "access.granted": ["order.payment_status", "order.amount", "contact.marketing_consent", "contact.owns_product", "contact.has_tag", "deal.stage", "time.hour_wib"],
  "intent.abandoned": ["intent.status", "contact.marketing_consent", "contact.owns_product", "contact.has_tag", "deal.stage", "time.hour_wib"],
  "contact.created": ["contact.marketing_consent", "contact.owns_product", "contact.has_tag", "deal.stage", "time.hour_wib"],
  "message.replied": ["contact.marketing_consent", "contact.owns_product", "contact.has_tag", "deal.stage", "time.hour_wib"],
};

export function validateDefinition(def: Definition): Issue[] {
  const issues: Issue[] = [];
  const add = (level: Issue["level"], code: string, step_key: string | null, message: string, port: Port | null = null) =>
    issues.push({ code, level, step_key, port, message });
  const err = (code: string, step_key: string | null, message: string, port: Port | null = null) => add("error", code, step_key, message, port);

  const byKey = new Map(def.steps.map((s) => [s.step_key, s]));
  const out = new Map<string, Map<Port, string>>();
  const incoming = new Map<string, number>();
  for (const e of def.edges) {
    if (!byKey.has(e.from) || !byKey.has(e.to)) {
      err("EDGE_BROKEN", e.from, `Garis ${e.from} → ${e.to} menunjuk blok yang tidak ada.`);
      continue;
    }
    if (!out.has(e.from)) out.set(e.from, new Map());
    out.get(e.from)!.set(e.port, e.to);
    incoming.set(e.to, (incoming.get(e.to) ?? 0) + 1);
  }

  if (def.steps.length > MAX_STEPS) err("TOO_MANY_STEPS", null, `Maksimal ${MAX_STEPS} blok per alur.`);

  // 1. Satu pemicu
  const triggers = def.steps.filter((s) => s.kind === "trigger");
  if (triggers.length === 0) err("NO_TRIGGER", null, "Alur belum punya blok pemicu.");
  for (const t of triggers.slice(1)) err("MULTIPLE_TRIGGERS", t.step_key, "Satu alur hanya boleh punya satu pemicu.");
  const trigger = triggers[0];
  const triggerEvent = trigger ? String((trigger.config as { event?: unknown }).event ?? "") : "";
  const availableFacts = FACTS_BY_TRIGGER[triggerEvent] ?? [];

  if (!def.steps.some((s) => s.kind === "end")) err("NO_END", null, "Alur belum punya blok akhir.");

  // 2. Konfigurasi per blok dan port
  for (const s of def.steps) {
    const label = `${STEP_KIND_LABEL[s.kind]} "${s.label}"`;
    const parsed = parseConfig(s.kind, s.config);
    if (!parsed.ok) {
      for (const i of parsed.issues) pushConfigIssue(s, label, i.path, i.message, err);
    } else {
      semanticChecks(s, label, parsed.value, availableFacts, err, add);
    }

    const required = parsed.ok ? portsOf({ kind: s.kind, config: parsed.value }) : portsOf(s);
    const have = out.get(s.step_key) ?? new Map<Port, string>();
    for (const p of required) {
      if (!have.has(p)) {
        const msg =
          p === "unknown"
            ? `${label}: cabang "Tidak pasti" belum ditangani. Sambungkan ke pemeriksaan ulang, tugas CS atau akhir.`
            : p === "timeout"
              ? `${label}: tunggu kejadian wajib punya jalur jika tenggat habis.`
              : `${label}: port "${PORT_LABEL[p]}" belum tersambung ke blok tujuan.`;
        err("PORT_EMPTY", s.step_key, msg, p);
      }
    }
    for (const p of have.keys()) {
      if (!required.includes(p)) err("PORT_INVALID", s.step_key, `${label}: port "${PORT_LABEL[p]}" tidak berlaku untuk blok ini.`, p);
    }
    if (s.kind === "trigger" && (incoming.get(s.step_key) ?? 0) > 0) err("TRIGGER_HAS_INCOMING", s.step_key, `${label}: pemicu tidak boleh menerima garis masuk.`);
  }

  // 3. Siklus (DFS)
  const color = new Map<string, 0 | 1 | 2>();
  const cyc = new Set<string>();
  const visit = (k: string, stack: string[]): void => {
    color.set(k, 1);
    stack.push(k);
    for (const to of out.get(k)?.values() ?? []) {
      if (color.get(to) === 1) {
        for (const x of stack.slice(stack.indexOf(to))) cyc.add(x);
      } else if (!color.get(to)) visit(to, stack);
    }
    stack.pop();
    color.set(k, 2);
  };
  for (const s of def.steps) if (!color.get(s.step_key)) visit(s.step_key, []);
  for (const k of cyc) err("CYCLE", k, `Blok "${byKey.get(k)!.label}" berada dalam siklus. Alur tidak boleh berputar.`);

  // 4. Jangkauan dari pemicu (blok yatim)
  if (trigger) {
    const reach = new Set<string>([trigger.step_key]);
    const q = [trigger.step_key];
    while (q.length) {
      const k = q.pop()!;
      for (const to of out.get(k)?.values() ?? []) {
        if (reach.has(to)) continue;
        reach.add(to);
        q.push(to);
      }
    }
    for (const s of def.steps) {
      if (!reach.has(s.step_key) && s.kind !== "trigger") err("UNREACHABLE", s.step_key, `${STEP_KIND_LABEL[s.kind]} "${s.label}" tidak terhubung dari pemicu (blok yatim).`);
    }
  }

  const rank = (i: Issue) => (i.level === "error" ? 0 : 1);
  const order = new Map(def.steps.map((s, i) => [s.step_key, i]));
  return issues.sort((a, b) => rank(a) - rank(b) || (order.get(a.step_key ?? "") ?? -1) - (order.get(b.step_key ?? "") ?? -1));
}

export const hasErrors = (issues: Issue[]): boolean => issues.some((i) => i.level === "error");

type Err = (code: string, step_key: string | null, message: string, port?: Port | null) => void;

function pushConfigIssue(s: StepDef, label: string, path: string, message: string, err: Err): void {
  const cfg = s.config as Record<string, unknown>;
  if (s.kind === "message" && (path.startsWith("template") || !cfg.template)) {
    err("MESSAGE_NO_TEMPLATE", s.step_key, `${label}: pilih template dan versi pesan.`);
    return;
  }
  if (s.kind === "task" && path === "assignee_id") return err("TASK_NO_ASSIGNEE", s.step_key, `${label}: tugas wajib punya PIC.`);
  if (s.kind === "task" && path === "due_minutes") return err("TASK_NO_DUE", s.step_key, `${label}: tugas wajib punya batas waktu.`);
  if (s.kind === "wait" && /amount|timeout|mode|unit/.test(path)) return err("WAIT_INVALID", s.step_key, `${label}: ${message}.`);
  err("CONFIG_INVALID", s.step_key, `${label}: ${path ? path + " " : ""}${message}.`);
}

function semanticChecks(
  s: StepDef,
  label: string,
  cfg: Record<string, unknown>,
  availableFacts: readonly FactField[],
  err: Err,
  add: (level: Issue["level"], code: string, step_key: string | null, message: string, port?: Port | null) => void,
): void {
  if (s.kind === "wait") {
    for (const i of waitIssues(cfg as unknown as WaitConfig)) err("TIMER_UNBOUNDED", s.step_key, `${label}: ${i.message}.`);
  }
  if (s.kind === "message") {
    const m = cfg as unknown as MessageConfig;
    const t = findTemplate(m.template.key, m.template.version);
    if (!t) {
      err("TEMPLATE_UNKNOWN", s.step_key, `${label}: template ${m.template.key} v${m.template.version} tidak ditemukan.`);
      return;
    }
    if (t.purpose !== m.purpose) err("TEMPLATE_PURPOSE", s.step_key, `${label}: template "${t.title}" untuk tujuan ${t.purpose}, bukan ${m.purpose}.`);
    for (const [name, allowed] of Object.entries(t.variables)) {
      const b = m.variables[name];
      if (!b) err("VARIABLE_MISSING", s.step_key, `${label}: variabel {${name}} belum diisi.`);
      else if (!allowed.includes(b)) err("VARIABLE_BINDING", s.step_key, `${label}: variabel {${name}} tidak boleh memakai ${b}.`);
    }
    if ((m.purpose === "upsell" || m.purpose === "cross_sell") && !m.offer_product_id) {
      err("OFFER_PRODUCT_MISSING", s.step_key, `${label}: pilih produk penawaran agar pemeriksaan "sudah dimiliki" berjalan.`);
    }
    if (!(MESSAGE_PURPOSES as readonly string[]).includes(m.purpose)) err("CONFIG_INVALID", s.step_key, `${label}: tujuan tidak dikenal.`);
    void isMarketingPurpose;
  }
  if (s.kind === "condition") {
    const c = cfg as unknown as ConditionConfig;
    for (const r of c.rules) {
      if (!availableFacts.includes(r.field)) {
        add("warning", "FACT_UNAVAILABLE", s.step_key, `${label}: pemicu alur ini tidak membawa data untuk "${r.field}"; hasilnya selalu "Tidak pasti".`);
      }
    }
  }
  if (s.kind === "offer") {
    const o = cfg as { source_product_id?: string; target_product_id?: string };
    if (!o.source_product_id || !o.target_product_id) err("OFFER_INVALID", s.step_key, `${label}: pilih produk asal dan tujuan.`);
  }
}

// Dipakai UI untuk memeriksa kondisi tanpa seluruh definisi.
export const conditionOk = (cfg: unknown): boolean => conditionConfig.safeParse(cfg).success;
