// Satu evaluator aturan untuk simulasi dan eksekusi (PRD 07 dan 08, ERD 10).
// Murni: menerima definisi, posisi token, fakta dan jam, lalu mengembalikan perpindahan, riwayat dan efek.
// Efek (pesan, tugas, tag, tahap, penawaran) hanyalah deskripsi. Simulasi menampilkannya sebagai pratinjau;
// eksekusi menerapkannya di basis data dalam transaksi yang sama dengan perpindahan token.
// Pemeriksaan wajib (pembayaran, izin, kepemilikan) ada di sini dan tidak dapat dimatikan lewat konfigurasi blok.

import type { ConditionConfig, MessageConfig, OfferConfig, StageConfig, TagConfig, TaskConfig, WaitConfig } from "./config";
import { parseConfig, toMinutes } from "./config";
import { isMarketingPurpose, type MessagePurpose } from "./messages";
import { evalCondition } from "./rules";
import type { AdvanceResult, Definition, Effect, Facts, Held, Port, StepDef, TokenState, Visit } from "./types";

export const WIB_OFFSET_MS = 7 * 3_600_000;
const MIN = 60_000;
/** Pemeriksaan ulang untuk status yang belum pasti pada blok pesan. */
export const MESSAGE_RECHECK = { minutes: 15, max: 3 } as const;

export interface Graph {
  steps: Map<string, StepDef>;
  next(key: string, port: Port): string | null;
  triggerKey: string | null;
  /** Batas kirim blok pesan pengingat (lihat late_minutes); null = pesan tidak terikat waktu. */
  deadline(key: string): Date | null;
}

export function buildGraph(def: Definition): Graph {
  const steps = new Map(def.steps.map((s) => [s.step_key, s]));
  const to = new Map<string, string>();
  for (const e of def.edges) to.set(`${e.from}:${e.port}`, e.to);
  // Satu-satunya blok sebelum `key`; null bila tidak ada atau lebih dari satu (bukan pengingat murni).
  const prev = (key: string) => {
    const from = def.edges.filter((e) => e.to === key);
    return from.length === 1 ? steps.get(from[0]!.from) : undefined;
  };
  return {
    steps,
    deadline: (key) => {
      const seen = new Set<string>();
      let s = prev(key);
      while (s?.kind === "message" && !seen.has(s.step_key)) {
        seen.add(s.step_key);
        s = prev(s.step_key);
      }
      const c = s?.kind === "wait" ? (s.config as { mode?: string; at?: string; late_minutes?: number }) : null;
      return c?.mode === "datetime" && c.late_minutes ? add(wibDateTime(c.at ?? ""), c.late_minutes) : null;
    },
    next: (key, port) => to.get(`${key}:${port}`) ?? null,
    triggerKey: def.steps.find((s) => s.kind === "trigger")?.step_key ?? null,
  };
}

export function initialToken(graph: Graph, now: Date): TokenState {
  if (!graph.triggerKey) throw new Error("Alur tidak punya pemicu.");
  return { stepKey: graph.triggerKey, status: "active", enteredAt: now, waitKind: null, resumeAt: null, waitKey: null, recheckCount: 0, outcome: null };
}

export const isTerminal = (t: TokenState): boolean => t.status === "done" || t.status === "cancelled" || t.status === "failed";

const add = (d: Date, minutes: number): Date => new Date(d.getTime() + minutes * MIN);
const wibDateTime = (at: string): Date => new Date(`${at}:00+07:00`);

/** Kemunculan berikutnya jam HH:MM WIB yang lebih besar dari `from`. */
export function nextClockWib(from: Date, hhmm: string): Date {
  const [h, m] = hhmm.split(":").map(Number) as [number, number];
  const wib = new Date(from.getTime() + WIB_OFFSET_MS);
  const cand = Date.UTC(wib.getUTCFullYear(), wib.getUTCMonth(), wib.getUTCDate(), h, m) - WIB_OFFSET_MS;
  return new Date(cand > from.getTime() ? cand : cand + 86_400_000);
}

// ---- Pemeriksaan wajib untuk blok pesan ----

export type Guard = { kind: "cancel"; code: string } | { kind: "hold"; reason: string } | null;

/** Pemeriksaan terakhir sebelum pesan dicatat/dikirim (PRD 12). Urutan: izin/STOP, lalu status bayar/kepemilikan. */
export function messageGuard(cfg: Pick<MessageConfig, "purpose" | "offer_product_id">, facts: Facts): Guard {
  const purpose = cfg.purpose as MessagePurpose;
  const consent = facts.get("contact.marketing_consent");
  if (consent.state === "unknown") return { kind: "hold", reason: "UNKNOWN_STATUS" };
  if (consent.value === "revoked") return { kind: "cancel", code: "OPT_OUT" };
  if (isMarketingPurpose(purpose) && consent.value !== "granted") return { kind: "cancel", code: "NO_CONSENT" };

  if (purpose === "payment_reminder") {
    const p = facts.get("order.payment_status");
    if (p.state === "unknown") return { kind: "hold", reason: "UNKNOWN_STATUS" };
    if (p.value === "paid") return { kind: "cancel", code: "PAID" };
    if (p.value === "closed") return { kind: "cancel", code: "ORDER_CLOSED" };
  } else if (purpose === "checkout_recovery") {
    const s = facts.get("intent.status");
    if (s.state === "unknown") return { kind: "hold", reason: "UNKNOWN_STATUS" };
    if (s.value !== "abandoned") return { kind: "cancel", code: "RECOVERED" };
  } else if (purpose === "upsell" || purpose === "cross_sell") {
    const o = facts.get("contact.owns_product", cfg.offer_product_id ?? "");
    if (o.state === "unknown") return { kind: "hold", reason: "UNKNOWN_STATUS" };
    if (o.value === true) return { kind: "cancel", code: "ALREADY_OWNED" };
  }
  return null;
}

/** Semua blok pesan yang masih dapat dicapai dari satu blok (termasuk dirinya). */
export function reachableMessages(graph: Graph, fromKey: string): { step: StepDef; cfg: MessageConfig }[] {
  const seen = new Set<string>();
  const stack = [fromKey];
  const found: { step: StepDef; cfg: MessageConfig }[] = [];
  while (stack.length) {
    const k = stack.pop()!;
    if (seen.has(k)) continue;
    seen.add(k);
    const s = graph.steps.get(k);
    if (!s) continue;
    if (s.kind === "message") {
      const p = parseConfig("message", s.config);
      if (p.ok) found.push({ step: s, cfg: p.value as unknown as MessageConfig });
    }
    for (const port of ["next", "yes", "no", "unknown", "event", "timeout", "offered", "skipped"] as Port[]) {
      const n = graph.next(k, port);
      if (n) stack.push(n);
    }
  }
  return found;
}

export interface Wake {
  kind: "event" | "guard";
  code: string;
}

export interface Sweep {
  /** Batalkan token segera (STOP/pencabutan izin; diproses walau alur dijeda). */
  cancel?: string;
  /** Bangunkan token dari jeda lebih awal (pembayaran/kepemilikan terdeteksi). */
  wake?: Wake;
}

/**
 * Pemeriksaan wajib yang berjalan walau timer belum selesai atau alur dijeda (PRD 08):
 * izin dicabut membatalkan token yang masih bisa mengirim pesan; pembayaran atau kepemilikan membangunkan token
 * supaya pengingat tidak relevan tidak menunggu timer. Fakta yang belum pasti tidak mengubah apa pun.
 */
export function sweepDecision(graph: Graph, token: TokenState, facts: Facts, paused: boolean): Sweep {
  if (isTerminal(token)) return {};
  const msgs = reachableMessages(graph, token.stepKey);
  if (msgs.length === 0) return {};
  const consent = facts.get("contact.marketing_consent");
  if (consent.state === "known" && consent.value === "revoked") return { cancel: "OPT_OUT" };
  if (paused) return {};
  if (token.status !== "waiting" && token.status !== "held") return {};

  const cur = graph.steps.get(token.stepKey);
  if (cur?.kind === "wait" && token.waitKind === "event") {
    const p = facts.get("order.payment_status");
    if (p.state === "known" && p.value === "paid") return { wake: { kind: "event", code: "PAID" } };
  }
  for (const { cfg } of msgs) {
    if (cfg.purpose === "payment_reminder") {
      const p = facts.get("order.payment_status");
      if (p.state === "known" && p.value === "paid") return { wake: { kind: "guard", code: "WOKEN_PAID" } };
    } else if (cfg.purpose === "checkout_recovery") {
      const s = facts.get("intent.status");
      if (s.state === "known" && s.value !== "abandoned") return { wake: { kind: "guard", code: "RECOVERED" } };
    } else if (cfg.purpose === "upsell" || cfg.purpose === "cross_sell") {
      const o = facts.get("contact.owns_product", cfg.offer_product_id ?? "");
      if (o.state === "known" && o.value === true) return { wake: { kind: "guard", code: "WOKEN_OWNED" } };
    }
  }
  return {};
}

/** Batalkan token pada blok saat ini dengan kode alasan, tanpa menjalankan blok. */
export function cancelToken(token: TokenState, code: string, now: Date, result = "cancelled"): AdvanceResult {
  const visit: Visit = { stepKey: token.stepKey, enteredAt: token.enteredAt, leftAt: now, result, port: null, toStepKey: null, reason: code, detail: {} };
  return {
    token: { ...token, status: "cancelled", outcome: code, waitKind: null, resumeAt: null, waitKey: null },
    visits: [visit],
    effects: [],
    holds: [],
  };
}

export interface AdvanceOptions {
  now: Date;
  facts: Facts;
  /** Alur dijeda: tidak ada blok yang berjalan. */
  paused?: boolean;
  wake?: Wake | null;
  maxSteps?: number;
}

/**
 * Jalankan token sampai terhenti (menunggu, ditahan, selesai, dibatalkan). Tidak mengubah masukan.
 * `now` adalah jam yang sama untuk seluruh langkah; simulasi memajukan jam virtual antarpemanggilan.
 */
export function advance(graph: Graph, input: TokenState, opts: AdvanceOptions): AdvanceResult {
  const { now, facts } = opts;
  let t: TokenState = { ...input };
  const visits: Visit[] = [];
  const effects: Effect[] = [];
  const holds: Held[] = [];
  let wake = opts.wake ?? null;
  const max = opts.maxSteps ?? 60;
  /** Jadwal pengingat sudah lewat saat peserta sampai di jedanya: pesan beruntun setelahnya dilewati. */
  let late = false;

  const done = (): AdvanceResult => ({ token: t, visits, effects, holds });
  if (isTerminal(t) || opts.paused) return done();

  const leave = (step: StepDef, port: Port, result: string, reason: string | null = null, detail: Record<string, unknown> = {}): boolean => {
    const to = graph.next(step.step_key, port);
    if (!to) {
      visits.push({ stepKey: step.step_key, enteredAt: t.enteredAt, leftAt: now, result: "cancelled", port: null, toStepKey: null, reason: "PORT_UNCONNECTED", detail: { port } });
      t = { ...t, status: "failed", outcome: "PORT_UNCONNECTED", waitKind: null, resumeAt: null, waitKey: null };
      return false;
    }
    visits.push({ stepKey: step.step_key, enteredAt: t.enteredAt, leftAt: now, result, port, toStepKey: to, reason, detail });
    t = { ...t, stepKey: to, status: "active", enteredAt: now, waitKind: null, resumeAt: null, waitKey: null, recheckCount: 0, outcome: null };
    return true;
  };

  const finish = (step: StepDef, status: "done" | "cancelled", outcome: string, result: string, reason: string | null): void => {
    visits.push({ stepKey: step.step_key, enteredAt: t.enteredAt, leftAt: now, result, port: null, toStepKey: null, reason, detail: {} });
    t = { ...t, status, outcome, waitKind: null, resumeAt: null, waitKey: null };
  };

  const hold = (step: StepDef, reason: string, minutes: number): void => {
    t = { ...t, status: "held", waitKind: "timer", resumeAt: add(now, minutes), waitKey: null, recheckCount: t.recheckCount + 1 };
    holds.push({ stepKey: step.step_key, at: now, resumeAt: t.resumeAt!, reason, count: t.recheckCount });
  };

  for (let i = 0; i < max; i++) {
    const step = graph.steps.get(t.stepKey);
    if (!step) {
      t = { ...t, status: "failed", outcome: "STEP_MISSING" };
      break;
    }

    if (t.status === "held") {
      const due = t.resumeAt !== null && t.resumeAt.getTime() <= now.getTime();
      if (!due && !wake) break;
      t = { ...t, status: "active", waitKind: null, resumeAt: null };
    }

    if (step.kind !== "message" && step.kind !== "wait") late = false;

    switch (step.kind) {
      case "trigger": {
        if (!leave(step, "next", "passed")) return done();
        break;
      }

      case "condition": {
        const p = parseConfig("condition", step.config);
        if (!p.ok) {
          t = { ...t, status: "failed", outcome: "CONFIG_INVALID" };
          return done();
        }
        const cfg = p.value as unknown as ConditionConfig;
        const tri = evalCondition(cfg, facts);
        if (tri === "unknown" && cfg.recheck && t.recheckCount < cfg.recheck.max) {
          hold(step, "UNKNOWN_STATUS", cfg.recheck.minutes);
          return done();
        }
        const port: Port = tri === "true" ? "yes" : tri === "false" ? "no" : "unknown";
        if (!leave(step, port, `branch_${port}`, tri === "unknown" ? "UNKNOWN_STATUS" : null, tri === "unknown" ? { rechecks: t.recheckCount } : {})) return done();
        break;
      }

      case "wait": {
        const p = parseConfig("wait", step.config);
        if (!p.ok) {
          t = { ...t, status: "failed", outcome: "CONFIG_INVALID" };
          return done();
        }
        const cfg = p.value as unknown as WaitConfig;
        if (t.status === "waiting") {
          const due = t.resumeAt !== null && t.resumeAt.getTime() <= now.getTime();
          if (!due && !wake) return done();
          if (t.waitKind === "event") {
            if (wake?.kind === "event") {
              wake = null;
              if (!leave(step, "event", "event", "PAID")) return done();
            } else if (due) {
              if (!leave(step, "timeout", "timeout", "TIMER")) return done();
            } else {
              wake = null; // bangun oleh pemeriksaan lain yang tidak relevan untuk blok ini; tetap menunggu
              return done();
            }
          } else {
            const w = wake;
            wake = null;
            if (!leave(step, "next", due ? "waited" : "woken", due ? null : (w?.code ?? "WOKEN"))) return done();
          }
          break;
        }
        // masuk baru
        if (cfg.mode === "event") {
          t = { ...t, status: "waiting", waitKind: "event", waitKey: cfg.event, resumeAt: add(now, toMinutes(cfg.timeout)) };
          return done();
        }
        let resume: Date;
        if (cfg.mode === "clock") resume = nextClockWib(now, cfg.at);
        else if (cfg.mode === "datetime") resume = wibDateTime(cfg.at);
        else {
          const base = cfg.reference === "enter" ? now : (facts.ref(cfg.reference) ?? now);
          resume = add(base, toMinutes(cfg));
        }
        if (resume.getTime() <= now.getTime()) {
          late = cfg.mode === "datetime" && cfg.late_minutes !== undefined;
          if (!leave(step, "next", "passed", late ? "PAST_TIME" : null, { immediate: true })) return done();
          break;
        }
        t = { ...t, status: "waiting", waitKind: "timer", waitKey: null, resumeAt: resume };
        return done();
      }

      case "message": {
        const p = parseConfig("message", step.config);
        if (!p.ok) {
          t = { ...t, status: "failed", outcome: "CONFIG_INVALID" };
          return done();
        }
        const cfg = p.value as unknown as MessageConfig;
        const deadline = graph.deadline(step.step_key);
        if (late || (deadline && now.getTime() > deadline.getTime())) {
          if (!leave(step, "next", "message_skipped", "PAST_TIME", { template: `${cfg.template.key}@${cfg.template.version}` })) return done();
          break;
        }
        const g = messageGuard(cfg, facts);
        if (g?.kind === "hold") {
          if (t.recheckCount < MESSAGE_RECHECK.max) {
            hold(step, g.reason, MESSAGE_RECHECK.minutes);
            return done();
          }
          effects.push({ type: "task", stepKey: step.step_key, at: now, title: "Status belum pasti, periksa sebelum pesan dikirim", kind: "payment_check", assignee: "deal_owner", dueAt: add(now, 60) });
          finish(step, "cancelled", "UNCERTAIN_EXHAUSTED", "message_blocked", "UNCERTAIN_EXHAUSTED");
          return done();
        }
        if (g?.kind === "cancel") {
          finish(step, "cancelled", g.code, "message_blocked", g.code);
          return done();
        }
        effects.push({
          type: "message",
          stepKey: step.step_key,
          at: now,
          purpose: cfg.purpose,
          template: cfg.template,
          variables: cfg.variables,
          ...(cfg.offer_product_id ? { offerProductId: cfg.offer_product_id } : {}),
          ...(deadline ? { expiresAt: deadline } : {}),
        });
        if (!leave(step, "next", "message_recorded", "MESSAGE_RECORDED", { purpose: cfg.purpose, template: `${cfg.template.key}@${cfg.template.version}` })) return done();
        break;
      }

      case "task": {
        const p = parseConfig("task", step.config);
        if (!p.ok) {
          t = { ...t, status: "failed", outcome: "CONFIG_INVALID" };
          return done();
        }
        const cfg = p.value as unknown as TaskConfig;
        effects.push({ type: "task", stepKey: step.step_key, at: now, title: cfg.title, kind: cfg.kind, assignee: cfg.assignee_id, dueAt: add(now, cfg.due_minutes) });
        if (!leave(step, "next", "task_created")) return done();
        break;
      }

      case "tag": {
        const p = parseConfig("tag", step.config);
        if (!p.ok) {
          t = { ...t, status: "failed", outcome: "CONFIG_INVALID" };
          return done();
        }
        const cfg = p.value as unknown as TagConfig;
        effects.push({ type: "tag", stepKey: step.step_key, at: now, tag: cfg.tag, op: cfg.op });
        if (!leave(step, "next", "tag_set")) return done();
        break;
      }

      case "stage": {
        const p = parseConfig("stage", step.config);
        if (!p.ok) {
          t = { ...t, status: "failed", outcome: "CONFIG_INVALID" };
          return done();
        }
        const cfg = p.value as unknown as StageConfig;
        effects.push({ type: "stage", stepKey: step.step_key, at: now, stage: cfg.stage, reason: cfg.reason ?? null, lossReason: cfg.loss_reason ?? null });
        if (!leave(step, "next", "stage_set")) return done();
        break;
      }

      case "offer": {
        const p = parseConfig("offer", step.config);
        if (!p.ok) {
          t = { ...t, status: "failed", outcome: "CONFIG_INVALID" };
          return done();
        }
        const cfg = p.value as unknown as OfferConfig;
        const owned = facts.get("contact.owns_product", cfg.target_product_id);
        if (owned.state === "unknown") {
          if (t.recheckCount < MESSAGE_RECHECK.max) {
            hold(step, "UNKNOWN_STATUS", MESSAGE_RECHECK.minutes);
            return done();
          }
          if (!leave(step, "skipped", "offer_skipped", "UNKNOWN_STATUS")) return done();
          break;
        }
        if (owned.value === true) {
          if (!leave(step, "skipped", "offer_skipped", "ALREADY_OWNED")) return done();
          break;
        }
        effects.push({ type: "offer", stepKey: step.step_key, at: now, kind: cfg.kind, sourceProductId: cfg.source_product_id, targetProductId: cfg.target_product_id, priority: cfg.priority });
        if (!leave(step, "offered", "offer_created")) return done();
        break;
      }

      case "end": {
        const outcome = (parseConfig("end", step.config).ok ? ((step.config as { outcome?: string }).outcome ?? "done") : "done") as "done" | "cancelled" | "needs_cs";
        if (outcome === "needs_cs") {
          effects.push({ type: "task", stepKey: step.step_key, at: now, title: "Perlu penanganan CS", kind: "follow_up", assignee: "deal_owner", dueAt: add(now, 60) });
        }
        finish(step, outcome === "cancelled" ? "cancelled" : "done", outcome, outcome === "cancelled" ? "cancelled" : "done", outcome === "done" ? null : outcome);
        return done();
      }
    }
    if (isTerminal(t)) break;
  }
  return done();
}
