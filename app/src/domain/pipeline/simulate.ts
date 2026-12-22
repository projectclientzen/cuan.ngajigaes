// Simulasi alur dengan jam virtual. Memakai evaluator yang SAMA dengan eksekusi (engine.ts); yang berbeda hanya
// sumber fakta (profil sintetis) dan penanganan efek (hanya pratinjau). Tidak ada I/O, tidak ada pesan keluar,
// tidak ada perubahan CRM: fungsi ini murni dan tidak punya akses jaringan atau basis data.

import { advance, buildGraph, cancelToken, initialToken, isTerminal, sweepDecision, type Graph } from "./engine";
import { findTemplate, renderTemplate } from "./messages";
import { toMinutes } from "./config";
import type { Definition, Effect, Fact, FactField, Facts, Port, StepDef, TokenState, Visit } from "./types";
import { reasonText, STEP_KIND_LABEL } from "./types";

export const SCENARIO_IDS = ["baseline", "paid_before_timer", "no_consent", "stop", "status_unknown", "already_owned", "purchase_while_paused"] as const;
export type ScenarioId = (typeof SCENARIO_IDS)[number];

export const SIM_START = new Date("2026-12-15T09:00:00+07:00");

export interface SimProfile {
  contactName: string;
  marketingConsent: "granted" | "none" | "revoked";
  paymentStatus: "unpaid" | "paid" | "closed" | "unknown";
  orderAmount: number;
  intentStatus: "active" | "abandoned" | "completed" | "expired" | "unknown";
  owned: string[];
  ownershipKnown: boolean;
  tags: string[];
  dealStage: string;
}

export interface SimEvent {
  atMinute: number;
  label: string;
  set?: Partial<SimProfile>;
  pause?: boolean;
  resume?: boolean;
}

export interface Scenario {
  id: ScenarioId;
  label: string;
  description: string;
  profile: SimProfile;
  events: SimEvent[];
}

export const SCENARIO_LABEL: Record<ScenarioId, { label: string; description: string }> = {
  baseline: { label: "Belum lunas, izin aktif", description: "Pelanggan belum membayar dan memberi izin. Pesan seharusnya dicatat." },
  paid_before_timer: { label: "Lunas sebelum timer", description: "Pelanggan membayar sebelum jeda selesai. Pengingat tidak boleh keluar." },
  no_consent: { label: "Tanpa izin promosi", description: "Belum ada bukti izin. Pesan promosi diblokir." },
  stop: { label: "STOP saat menunggu", description: "Pelanggan membalas STOP ketika alur menunggu. Token dibatalkan seketika." },
  status_unknown: { label: "Status belum pasti", description: "Status order/checkout tidak dapat diverifikasi. Alur menahan, memeriksa ulang, lalu menyerahkan ke CS." },
  already_owned: { label: "Produk tujuan sudah dimiliki", description: "Pelanggan sudah memiliki produk tujuan (mis. lewat bundel). Tidak boleh ada promosi produk yang sama." },
  purchase_while_paused: { label: "Pembelian saat alur dijeda", description: "Alur dijeda, pelanggan membayar, lalu alur dilanjutkan. Pengingat harus tetap dibatalkan." },
};

const BASE_PROFILE: SimProfile = {
  contactName: "Nadia Ramadhan",
  marketingConsent: "granted",
  paymentStatus: "unpaid",
  orderAmount: 89_000,
  intentStatus: "abandoned",
  owned: [],
  ownershipKnown: true,
  tags: [],
  dealStage: "menunggu_bayar",
};

/** Menit jeda pertama pada jalur utama (dipakai menaruh kejadian skenario sebelum jeda selesai). */
export function firstWaitMinutes(def: Definition): number {
  const g = buildGraph(def);
  let key = g.triggerKey;
  const seen = new Set<string>();
  while (key && !seen.has(key)) {
    seen.add(key);
    const s = g.steps.get(key);
    if (!s) break;
    if (s.kind === "wait") {
      const c = s.config as { mode?: string; amount?: number; unit?: "minute" | "hour" | "day"; timeout?: { amount: number; unit: "minute" | "hour" | "day" } };
      if (c.mode === "duration" && c.amount && c.unit) return toMinutes({ amount: c.amount, unit: c.unit });
      if (c.mode === "event" && c.timeout) return toMinutes(c.timeout);
      return 60;
    }
    key = g.next(key, "next") ?? g.next(key, "yes");
  }
  return 60;
}

/** Produk tujuan yang terbaca dari alur (blok penawaran, pesan atau kondisi kepemilikan). */
export function targetProductOf(def: Definition): string | null {
  for (const s of def.steps) {
    const c = s.config as Record<string, unknown>;
    if (s.kind === "offer" && typeof c.target_product_id === "string" && c.target_product_id) return c.target_product_id;
    if (s.kind === "message" && typeof c.offer_product_id === "string" && c.offer_product_id) return c.offer_product_id;
    if (s.kind === "condition") {
      for (const r of (c.rules as { field?: string; value?: unknown }[] | undefined) ?? []) {
        if (r.field === "contact.owns_product" && typeof r.value === "string" && r.value) return r.value;
      }
    }
  }
  return null;
}

export function buildScenario(def: Definition, id: ScenarioId): Scenario {
  const wait = Math.max(3, firstWaitMinutes(def));
  const at = (f: number) => Math.max(1, Math.round(wait * f));
  const meta = SCENARIO_LABEL[id];
  const base: Scenario = { id, label: meta.label, description: meta.description, profile: { ...BASE_PROFILE }, events: [] };
  switch (id) {
    case "baseline":
      return base;
    case "paid_before_timer":
      return { ...base, events: [{ atMinute: at(0.33), label: "Pelanggan membayar", set: { paymentStatus: "paid", intentStatus: "completed", dealStage: "menang" } }] };
    case "no_consent":
      return { ...base, profile: { ...base.profile, marketingConsent: "none" } };
    case "stop":
      return { ...base, events: [{ atMinute: at(0.5), label: "Pelanggan membalas STOP", set: { marketingConsent: "revoked" } }] };
    case "status_unknown":
      return { ...base, profile: { ...base.profile, paymentStatus: "unknown", intentStatus: "unknown", ownershipKnown: false } };
    case "already_owned": {
      const target = targetProductOf(def);
      return { ...base, profile: { ...base.profile, owned: target ? [target] : [] } };
    }
    case "purchase_while_paused":
      return {
        ...base,
        events: [
          { atMinute: at(0.2), label: "Pemilik menjeda alur", pause: true },
          { atMinute: at(0.4), label: "Pelanggan membayar", set: { paymentStatus: "paid", intentStatus: "completed" } },
          { atMinute: at(1.5), label: "Pemilik melanjutkan alur", resume: true },
        ],
      };
  }
}

function profileFacts(p: SimProfile, now: Date, t0: Date): Facts {
  const known = (value: string | number | boolean): Fact => ({ state: "known", value });
  const unknown = (reason: string): Fact => ({ state: "unknown", reason });
  return {
    get(field: FactField, arg?: string): Fact {
      switch (field) {
        case "order.payment_status":
          return p.paymentStatus === "unknown" ? unknown("Status pembayaran tidak dapat diverifikasi") : known(p.paymentStatus);
        case "order.amount":
          return known(p.orderAmount);
        case "intent.status":
          return p.intentStatus === "unknown" ? unknown("Status checkout tidak dapat diverifikasi") : known(p.intentStatus);
        case "contact.marketing_consent":
          return known(p.marketingConsent);
        case "contact.owns_product":
          return p.ownershipKnown ? known(p.owned.includes(arg ?? "")) : unknown("Kepemilikan belum dapat dipastikan");
        case "contact.has_tag":
          return known(p.tags.includes(arg ?? ""));
        case "deal.stage":
          return known(p.dealStage);
        case "time.hour_wib":
          return known(new Date(now.getTime() + 7 * 3_600_000).getUTCHours());
      }
    },
    ref: () => t0,
  };
}

export interface TimelineEntry {
  minute: number;
  at: string;
  type: "step" | "event" | "effect" | "block" | "hold" | "end";
  step_key: string | null;
  text: string;
  reason: string | null;
}

export interface SimMessagePreview {
  at_minute: number;
  step_key: string;
  purpose: string;
  text: string;
  /** Selalu true: tidak dikirim ke mana pun. */
  simulated: true;
}

export interface SimResult {
  scenario: { id: ScenarioId; label: string; description: string };
  start_at: string;
  timeline: TimelineEntry[];
  path: { steps: string[]; edges: { from: string; to: string; port: Port }[] };
  final: { status: TokenState["status"]; outcome: string | null; step_key: string; reason: string };
  messages: SimMessagePreview[];
  effects: { type: Effect["type"]; step_key: string; minute: number; text: string }[];
  /** Jumlah panggilan keluar selama simulasi. Selalu 0. */
  outbound_calls: 0;
  clock: "virtual";
}

const minuteOf = (t0: Date, d: Date) => Math.round(((d.getTime() - t0.getTime()) / 60_000) * 100) / 100;

function describeVisit(step: StepDef | undefined, v: Visit): string {
  const name = step ? `${STEP_KIND_LABEL[step.kind]} "${step.label}"` : v.stepKey;
  switch (v.result) {
    case "passed":
      return `${name}: dilewati.`;
    case "waited":
      return `${name}: jeda selesai.`;
    case "woken":
      return `${name}: jeda diakhiri lebih awal. ${reasonText(v.reason)}`;
    case "timeout":
      return `${name}: tenggat habis tanpa kejadian.`;
    case "event":
      return `${name}: kejadian terjadi sebelum tenggat.`;
    case "branch_yes":
      return `${name}: Ya.`;
    case "branch_no":
      return `${name}: Tidak.`;
    case "branch_unknown":
      return `${name}: Tidak pasti. ${reasonText(v.reason)}`;
    case "message_recorded":
      return `${name}: pesan dicatat sebagai pratinjau (tidak dikirim).`;
    case "message_blocked":
      return `${name}: pesan dibatalkan. ${reasonText(v.reason)}`;
    case "message_skipped":
      return `${name}: ${reasonText(v.reason)}.`;
    case "task_created":
      return `${name}: tugas CS dibuat (pratinjau).`;
    case "tag_set":
      return `${name}: tag diterapkan (pratinjau).`;
    case "stage_set":
      return `${name}: tahap diubah (pratinjau).`;
    case "offer_created":
      return `${name}: peluang penawaran dibuat (pratinjau).`;
    case "offer_skipped":
      return `${name}: penawaran dilewati. ${reasonText(v.reason)}`;
    case "done":
      return `${name}: selesai.`;
    case "cancelled":
      return `${name}: dibatalkan. ${reasonText(v.reason)}`;
    default:
      return `${name}: ${v.result}.`;
  }
}

function describeEffect(e: Effect): string {
  switch (e.type) {
    case "message":
      return `Pesan ${e.template.key} v${e.template.version} (${e.purpose})`;
    case "task":
      return `Tugas "${e.title}" untuk ${e.assignee === "deal_owner" ? "PIC peluang" : "PIC terpilih"}`;
    case "tag":
      return `Tag ${e.tag} ${e.op === "add" ? "ditambahkan" : "dihapus"}`;
    case "stage":
      return `Tahap peluang menjadi ${e.stage}`;
    case "offer":
      return `Peluang ${e.kind === "upsell" ? "upsell" : "cross-sell"} dibuat`;
  }
}

/** Jalankan satu skenario pada definisi. Deterministik dan tanpa efek samping. */
export function simulate(def: Definition, scenarioId: ScenarioId, startAt: Date = SIM_START): SimResult {
  const sc = buildScenario(def, scenarioId);
  const g: Graph = buildGraph(def);
  const t0 = startAt;
  const timeline: TimelineEntry[] = [];
  const messages: SimMessagePreview[] = [];
  const effects: SimResult["effects"] = [];
  const pathSteps: string[] = [];
  const pathEdges: SimResult["path"]["edges"] = [];
  const profile: SimProfile = { ...sc.profile, owned: [...sc.profile.owned], tags: [...sc.profile.tags] };
  const events = [...sc.events].sort((a, b) => a.atMinute - b.atMinute);
  let paused = false;
  let now = t0;

  if (!g.triggerKey) {
    return {
      scenario: { id: sc.id, label: sc.label, description: sc.description },
      start_at: t0.toISOString(),
      timeline: [{ minute: 0, at: t0.toISOString(), type: "block", step_key: null, text: "Alur belum punya pemicu.", reason: null }],
      path: { steps: [], edges: [] },
      final: { status: "failed", outcome: "NO_TRIGGER", step_key: "", reason: "Alur belum punya pemicu." },
      messages,
      effects,
      outbound_calls: 0,
      clock: "virtual",
    };
  }

  let token = initialToken(g, now);
  pathSteps.push(token.stepKey);

  const record = (r: { visits: Visit[]; effects: Effect[]; holds: { stepKey: string; at: Date; resumeAt: Date; reason: string; count: number }[] }) => {
    for (const v of r.visits) {
      const step = g.steps.get(v.stepKey);
      timeline.push({ minute: minuteOf(t0, v.leftAt), at: v.leftAt.toISOString(), type: v.result === "message_blocked" || v.result === "cancelled" ? "block" : v.result === "done" ? "end" : "step", step_key: v.stepKey, text: describeVisit(step, v), reason: v.reason });
      if (v.toStepKey && v.port) {
        pathEdges.push({ from: v.stepKey, to: v.toStepKey, port: v.port });
        if (pathSteps[pathSteps.length - 1] !== v.toStepKey) pathSteps.push(v.toStepKey);
      }
    }
    for (const h of r.holds) {
      timeline.push({
        minute: minuteOf(t0, h.at),
        at: h.at.toISOString(),
        type: "hold",
        step_key: h.stepKey,
        text: `Status belum pasti. Ditahan dan diperiksa ulang pada menit ${minuteOf(t0, h.resumeAt)} (percobaan ${h.count}).`,
        reason: h.reason,
      });
    }
    for (const e of r.effects) {
      const minute = minuteOf(t0, e.at);
      effects.push({ type: e.type, step_key: e.stepKey, minute, text: describeEffect(e) });
      if (e.type === "message") {
        const tpl = findTemplate(e.template.key, e.template.version);
        const vals: Record<string, string> = {};
        for (const [name, binding] of Object.entries(e.variables)) {
          vals[name] = binding === "contact.first_name" ? (profile.contactName.split(" ")[0] ?? "Kak") : binding === "order.amount" ? `Rp${profile.orderAmount.toLocaleString("id-ID")}` : binding === "order.external_id" ? "NG15795" : "https://contoh.test/tautan";
        }
        messages.push({ at_minute: minute, step_key: e.stepKey, purpose: e.purpose, text: tpl ? renderTemplate(tpl.body, vals) : "(template tidak ditemukan)", simulated: true });
      }
    }
  };

  const applyEvent = (ev: SimEvent) => {
    if (ev.set) Object.assign(profile, ev.set);
    if (ev.pause) paused = true;
    if (ev.resume) paused = false;
    timeline.push({ minute: ev.atMinute, at: now.toISOString(), type: "event", step_key: null, text: ev.label, reason: null });
  };

  // Putaran: proses dulu, lalu loncat ke waktu berikutnya yang relevan (jatuh tempo token atau kejadian skenario).
  for (let guard = 0; guard < 200; guard++) {
    const facts = profileFacts(profile, now, t0);
    const sw = sweepDecision(g, token, facts, paused);
    if (sw.cancel) {
      const r = cancelToken(token, sw.cancel, now);
      token = r.token;
      record(r);
      break;
    }
    const r = advance(g, token, { now, facts, paused, wake: sw.wake ?? null });
    token = r.token;
    record(r);
    if (isTerminal(token)) break;

    const nextEvent = events[0];
    const due = token.resumeAt && !paused ? token.resumeAt : null;
    const nextEventAt = nextEvent ? new Date(t0.getTime() + nextEvent.atMinute * 60_000) : null;
    let nextAt: Date | null = null;
    if (due && nextEventAt) nextAt = due.getTime() <= nextEventAt.getTime() ? due : nextEventAt;
    else nextAt = due ?? nextEventAt;
    if (!nextAt) break;
    now = nextAt.getTime() > now.getTime() ? nextAt : now;
    // terapkan semua kejadian yang jatuh tempo pada/sebelum `now`, lalu proses ulang
    while (events[0] && t0.getTime() + events[0]!.atMinute * 60_000 <= now.getTime()) applyEvent(events.shift()!);
    if (!due && !nextEvent) break;
  }

  const step = g.steps.get(token.stepKey);
  let reason = token.outcome ? reasonText(token.outcome) : "";
  if (!isTerminal(token)) {
    reason = paused ? reasonText("PIPELINE_PAUSED") : token.status === "waiting" ? reasonText(token.waitKind === "event" ? "EVENT" : "TIMER") : reasonText("UNKNOWN_STATUS");
  }
  if (!reason && step) reason = `Berhenti di ${STEP_KIND_LABEL[step.kind]} "${step.label}".`;
  return {
    scenario: { id: sc.id, label: sc.label, description: sc.description },
    start_at: t0.toISOString(),
    timeline: timeline.sort((a, b) => a.minute - b.minute),
    path: { steps: pathSteps, edges: pathEdges },
    final: { status: token.status, outcome: token.outcome, step_key: token.stepKey, reason },
    messages,
    effects,
    outbound_calls: 0,
    clock: "virtual",
  };
}
