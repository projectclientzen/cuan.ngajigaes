// Eksekusi alur di PostgreSQL. Memakai evaluator yang sama dengan simulasi (src/domain/pipeline/engine.ts).
// Aturan (ERD 10): run mengunci versi; satu token per peserta; transisi mengunci baris token (FOR UPDATE) lalu
// menulis riwayat, memperbarui token, mencatat efek dan menambah change_outbox dalam SATU transaksi.
// Tidak ada pengiriman: efek "pesan" hanya dicatat di flow_history (transport WooWa baru ada di P6).

import type { Pool, PoolClient } from "pg";
import { isAfterSalesDefinition, stageAllowed } from "@/domain/pipeline/config";
import { advance, buildGraph, cancelToken, initialToken, isTerminal, reachableMessages, sweepDecision, type Graph } from "@/domain/pipeline/engine";
import type { AdvanceResult, Definition, Effect, Fact, FactField, Facts, StepDef, TokenState } from "@/domain/pipeline/types";
import type { OutboundPurpose } from "@/domain/woowa/types";
import { appendOutbox } from "@/server/db/outbox";
import { realSendMode } from "@/server/woowa/live-switch";
import { enqueueFlowMessage } from "@/server/woowa/pg-outbound";
import { maybeOne, rows, toSafeInt, withTx, type Queryable } from "@/server/db/tx";
import { linkOfferOrders } from "./offer-link";
import { awaitingReply, markPetaOffered, planProductMaps } from "./product-map";

// ---- Definisi ----

export interface LoadedWorkflow {
  definition: Definition;
  graph: Graph;
  stepIds: Map<string, string>;
  edgeIds: Map<string, string>; // `${from_key}:${port}` -> edge id
}

const cache = new Map<string, LoadedWorkflow>();

export async function loadDefinition(q: Queryable, workflowId: string): Promise<Definition & { stepIds: Map<string, string>; edgeIds: Map<string, string> }> {
  const steps = await rows<{ id: string; step_key: string; kind: StepDef["kind"]; label: string; x: number; y: number; config: Record<string, unknown> }>(
    q,
    "select id, step_key, kind, label, x, y, config from steps where workflow_id = $1 order by created_at, step_key",
    [workflowId],
  );
  const edges = await rows<{ id: string; fk: string; tk: string; port: Definition["edges"][number]["port"] }>(
    q,
    `select e.id, f.step_key as fk, t.step_key as tk, e.port
       from flow_edges e
       join steps f on f.id = e.from_step_id
       join steps t on t.id = e.to_step_id
      where e.workflow_id = $1 order by e.priority, f.step_key, e.port`,
    [workflowId],
  );
  return {
    steps: steps.map((s) => ({ step_key: s.step_key, kind: s.kind, label: s.label, x: s.x, y: s.y, config: s.config })),
    edges: edges.map((e) => ({ from: e.fk, to: e.tk, port: e.port })),
    stepIds: new Map(steps.map((s) => [s.step_key, s.id])),
    edgeIds: new Map(edges.map((e) => [`${e.fk}:${e.port}`, e.id])),
  };
}

/** Versi non-draf tidak pernah berubah, jadi aman di-cache per proses. Draf tidak pernah dimuat lewat jalur ini. */
export async function loadWorkflow(q: Queryable, workflowId: string): Promise<LoadedWorkflow> {
  const hit = cache.get(workflowId);
  if (hit) return hit;
  const status = await maybeOne<{ status: string }>(q, "select status from workflows where id = $1", [workflowId]);
  const d = await loadDefinition(q, workflowId);
  const wf: LoadedWorkflow = { definition: { steps: d.steps, edges: d.edges }, graph: buildGraph(d), stepIds: d.stepIds, edgeIds: d.edgeIds };
  if (status && status.status !== "draft") cache.set(workflowId, wf);
  return wf;
}

export const clearWorkflowCache = (): void => cache.clear();

// ---- Fakta dari basis data ----

interface Snapshot {
  stage: string;
  dealOwner: string | null;
  contactOwner: string | null;
  orderId: string | null;
  orderPayment: string | null;
  orderStatus: string | null;
  orderPaidAt: Date | null;
  orderTotal: number | null;
  orderedAt: Date | null;
  intentId: string | null;
  intentStatus: string | null;
  intentLastActivity: Date | null;
  intentHasOrder: boolean;
  consent: "granted" | "revoked" | "none";
  owned: Set<string>;
  tags: Set<string>;
}

const PAID = ["paid", "settled", "partial_refund", "refunded"];

export async function loadSnapshot(q: Queryable, storeUuid: string, dealId: string, contactId: string): Promise<Snapshot> {
  const d = await maybeOne<{
    stage: string; owner_id: string | null; contact_owner: string | null; intent_id: string | null; result_order_id: string | null;
    order_id: string | null; payment_status: string | null; order_status: string | null; paid_at: Date | null; invoice_total: string | null; ordered_at: Date | null;
    intent_status: string | null; last_activity: Date | null; intent_has_order: boolean | null; consent: "granted" | "revoked" | "none";
  }>(
    q,
    `select d.stage, d.owner_id, c.owner_id as contact_owner, d.intent_id, d.result_order_id,
            o.id as order_id, o.payment_status, o.order_status, o.paid_at, o.invoice_total::text, o.ordered_at,
            i.status as intent_status, i.last_activity,
            case when d.intent_id is null then null
                 else exists (select 1 from orders oo where oo.store_id = d.store_id and oo.intent_id = d.intent_id) end as intent_has_order,
            ng_contact_consent(d.contact_id, 'marketing') as consent
       from deals d
       join contacts c on c.id = d.contact_id
       left join orders o on o.store_id = d.store_id and o.id = coalesce(d.result_order_id, d.origin_order_id)
       left join intents i on i.store_id = d.store_id and i.id = d.intent_id
      where d.id = $1 and d.store_id = $2`,
    [dealId, storeUuid],
  );
  if (!d) throw new Error("Peluang token tidak ditemukan.");
  const owned = await rows<{ product_id: string }>(q, "select product_id from ng_contact_products($1, $2)", [storeUuid, contactId]);
  const tags = await rows<{ name: string }>(q, "select name from contact_tags where contact_id = $1", [contactId]);
  return {
    stage: d.stage,
    dealOwner: d.owner_id,
    contactOwner: d.contact_owner,
    orderId: d.order_id,
    orderPayment: d.payment_status,
    orderStatus: d.order_status,
    orderPaidAt: d.paid_at,
    orderTotal: d.invoice_total === null ? null : toSafeInt(d.invoice_total),
    orderedAt: d.ordered_at,
    intentId: d.intent_id,
    intentStatus: d.intent_status,
    intentLastActivity: d.last_activity,
    intentHasOrder: d.intent_has_order === true || d.result_order_id !== null,
    consent: d.consent,
    owned: new Set(owned.map((r) => r.product_id.toLowerCase())),
    tags: new Set(tags.map((t) => t.name)),
  };
}

export function factsFromSnapshot(s: Snapshot, now: Date): Facts {
  const known = (value: string | number | boolean): Fact => ({ state: "known", value });
  const unknown = (reason: string): Fact => ({ state: "unknown", reason });
  return {
    get(field: FactField, arg?: string): Fact {
      switch (field) {
        case "order.payment_status": {
          if (!s.orderId) return unknown("Tidak ada order pada peluang ini");
          const p = s.orderPayment ?? "unknown";
          if (PAID.includes(p)) return known("paid");
          if (p === "unpaid" || p === "pending") return s.orderStatus === "cancelled" || s.orderStatus === "deleted" ? known("closed") : known("unpaid");
          if (p === "failed" || p === "expired") return known("closed");
          return unknown("Status pembayaran belum pasti");
        }
        case "order.amount":
          return s.orderTotal === null ? unknown("Tidak ada order pada peluang ini") : known(s.orderTotal);
        case "intent.status":
          if (!s.intentId) return unknown("Tidak ada checkout pada peluang ini");
          return s.intentHasOrder ? known("completed") : s.intentStatus ? known(s.intentStatus) : unknown("Status checkout belum pasti");
        case "contact.marketing_consent":
          return known(s.consent);
        case "contact.owns_product":
          return known(s.owned.has((arg ?? "").toLowerCase()));
        case "contact.has_tag":
          return known(s.tags.has(arg ?? ""));
        case "deal.stage":
          return known(s.stage);
        case "time.hour_wib":
          return known(new Date(now.getTime() + 7 * 3_600_000).getUTCHours());
      }
    },
    ref(name) {
      return name === "order_created" ? s.orderedAt : s.intentLastActivity;
    },
  };
}

// ---- Token ----

interface TokenRow {
  id: string;
  store_id: string;
  run_id: string;
  workflow_id: string;
  deal_id: string;
  contact_id: string;
  step_key: string;
  state: TokenState["status"];
  outcome: string | null;
  wait_kind: "timer" | "event" | null;
  resume_at: Date | null;
  wait_key: string | null;
  recheck_count: number;
  entered_step_at: Date;
  pipeline_id: string;
  pipeline_status: string;
}

const TOKEN_SELECT = `select ft.id, ft.store_id, ft.run_id, ft.workflow_id, ft.deal_id, ft.contact_id, st.step_key, ft.state, ft.outcome,
       ft.wait_kind, ft.resume_at, ft.wait_key, ft.recheck_count, ft.entered_step_at, r.pipeline_id, p.status as pipeline_status
  from flow_tokens ft
  join steps st on st.id = ft.current_step_id
  join runs r on r.id = ft.run_id
  join pipelines p on p.id = r.pipeline_id`;

const toState = (t: TokenRow): TokenState => ({
  stepKey: t.step_key,
  status: t.state,
  enteredAt: t.entered_step_at,
  waitKind: t.wait_kind,
  resumeAt: t.resume_at,
  waitKey: t.wait_key,
  recheckCount: t.recheck_count,
  outcome: t.outcome,
});

/** Tulis hasil advance: riwayat, token, efek, run dan outbox. Dipanggil dalam transaksi yang memegang kunci token. */
async function persist(tx: Queryable, t: TokenRow, wf: LoadedWorkflow, res: AdvanceResult, snap: Snapshot, now: Date): Promise<void> {
  const historyByStep = new Map<string, string>();
  for (const v of res.visits) {
    const stepId = wf.stepIds.get(v.stepKey);
    if (!stepId) continue;
    const edgeId = v.port ? (wf.edgeIds.get(`${v.stepKey}:${v.port}`) ?? null) : null;
    const h = await maybeOne<{ id: string }>(
      tx,
      `insert into flow_history (store_id, token_id, step_id, edge_id, entered_at, left_at, result, reason, detail)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb) returning id`,
      [t.store_id, t.id, stepId, edgeId, v.enteredAt, v.leftAt < v.enteredAt ? v.enteredAt : v.leftAt, v.result, v.reason, JSON.stringify(v.detail)],
    );
    if (h) historyByStep.set(v.stepKey, h.id);
  }

  const tok = res.token;
  const terminal = isTerminal(tok);
  await tx.query(
    `update flow_tokens set current_step_id = $2, state = $3, outcome = $4, wait_kind = $5, resume_at = $6, wait_key = $7,
            recheck_count = $8, entered_step_at = $9, revision = revision + 1, finished_at = $10
      where id = $1`,
    [t.id, wf.stepIds.get(tok.stepKey), tok.status, tok.outcome, tok.waitKind, tok.resumeAt, tok.waitKey, tok.recheckCount, tok.enteredAt, terminal ? now : null],
  );

  const afterSales = isAfterSalesDefinition(wf.definition);
  for (const e of res.effects) await applyEffect(tx, t, snap, e, historyByStep.get(e.stepKey) ?? null, now, afterSales);

  if (terminal) {
    await tx.query(
      `update runs set state = $2, finished_at = $3
        where id = $1 and state = 'running' and not exists (select 1 from flow_tokens x where x.run_id = $1 and x.state in ('active','waiting','held'))`,
      [t.run_id, tok.status === "done" ? "done" : "cancelled", now],
    );
  }
  await appendOutbox(tx, t.store_id, "pipeline", t.pipeline_id);
}

async function applyEffect(tx: Queryable, t: TokenRow, snap: Snapshot, e: Effect, historyId: string | null, now: Date, afterSales: boolean): Promise<void> {
  switch (e.type) {
    case "message":
      // Riwayat langkah dicatat oleh visit (result message_recorded). P6: pesan juga diantrekan ke pengendali kirim yang sama
      // dengan broadcast, dalam transaksi yang sama dengan perpindahan token. Mode simulasi kecuali saklar "Kirim nyata"
      // alur ini menyala (B9); tidak ada panggilan keluar di sini.
      await enqueueFlowMessage(tx, {
        storeUuid: t.store_id, tokenId: t.id, stepKey: e.stepKey, contactId: t.contact_id, dealId: t.deal_id, orderId: snap.orderId, intentId: snap.intentId,
        purpose: e.purpose as OutboundPurpose, templateKey: e.template.key, templateVersion: e.template.version, offerProductId: e.offerProductId ?? null, mode: await realSendMode(tx, t.store_id, `pipeline:${t.pipeline_id}`), now, afterSales, expiresAt: e.expiresAt ?? null,
      });
      return;
    case "task": {
      const assignee = e.assignee === "deal_owner" ? (snap.dealOwner ?? snap.contactOwner) : e.assignee;
      await tx.query(
        `insert into tasks (store_id, deal_id, contact_id, assignee_id, kind, title, due_at, dedupe_key)
         values ($1, $2, $3, $4, $5, $6, $7, $8)
         on conflict (store_id, dedupe_key) where dedupe_key is not null do nothing`,
        [t.store_id, t.deal_id, t.contact_id, assignee, e.kind, e.title, e.dueAt, `flow:${t.id}:${e.stepKey}`],
      );
      return;
    }
    case "tag":
      if (e.op === "add") {
        await tx.query("insert into contact_tags (store_id, contact_id, name) values ($1, $2, $3) on conflict (contact_id, name) do nothing", [t.store_id, t.contact_id, e.tag]);
      } else {
        await tx.query("delete from contact_tags where contact_id = $1 and name = $2", [t.contact_id, e.tag]);
      }
      return;
    case "stage": {
      const prev = await maybeOne<{ stage: string; kind: string }>(tx, "select stage, kind from deals where id = $1 for update", [t.deal_id]);
      if (!prev || ["menang", "hilang", "selesai"].includes(prev.stage) || prev.stage === e.stage || !stageAllowed(prev.kind, e.stage)) return;
      const lost = e.stage === "hilang";
      await tx.query("update deals set stage = $2, closed_at = $3, loss_reason = $4 where id = $1", [t.deal_id, e.stage, lost || e.stage === "selesai" ? now : null, lost ? (e.lossReason ?? "Ditutup oleh alur") : null]);
      await tx.query(
        "insert into stage_history (store_id, deal_id, flow_history_id, source, previous_stage, next_stage, changed_at, reason) values ($1, $2, $3, 'flow', $4, $5, $6, $7)",
        [t.store_id, t.deal_id, historyId, prev.stage, e.stage, now, e.reason ?? "Diubah oleh alur"],
      );
      return;
    }
    case "offer": {
      const d = await maybeOne<{ origin: string | null; owner_id: string | null; price: string | null }>(
        tx,
        `select coalesce(d.result_order_id, d.origin_order_id) as origin, d.owner_id, (select price::text from products where id = $2) as price from deals d where d.id = $1`,
        [t.deal_id, e.targetProductId],
      );
      if (!d?.origin) return;
      const offer = await maybeOne<{ id: string }>(
        tx,
        `insert into offers (source_id, target_id, kind, priority) values ($1, $2, $3, $4)
         on conflict (source_id, target_id, kind) do update set priority = offers.priority returning id`,
        [e.sourceProductId, e.targetProductId, e.kind, e.priority],
      );
      const created = await maybeOne<{ id: string }>(
        tx,
        `insert into deals (store_id, contact_id, owner_id, pipeline_id, kind, offer_id, origin_order_id, stage, potential, opened_at)
         values ($1, $2, $3, (select r.pipeline_id from runs r where r.id = $4), $5, $6, $7, 'siap_ditawari', $8, $9)
         on conflict (origin_order_id, offer_id) where origin_order_id is not null and offer_id is not null do nothing
         returning id`,
        [t.store_id, t.contact_id, d.owner_id, t.run_id, e.kind, offer!.id, d.origin, toSafeInt(d.price ?? "0"), now],
      );
      if (created) {
        await tx.query(
          "insert into stage_history (store_id, deal_id, flow_history_id, source, previous_stage, next_stage, changed_at, reason) values ($1, $2, $3, 'flow', null, 'siap_ditawari', $4, 'Penawaran dibuat oleh alur')",
          [t.store_id, created.id, historyId, now],
        );
      }
      return;
    }
  }
}

export interface ProcessResult {
  changed: boolean;
  status: TokenState["status"] | "skipped";
}

/**
 * Balasan WA menghentikan sementara alur after-sales dan alur yang menawarkan produk, sampai tugas "Balas pelanggan" selesai.
 * Alur berpemicu balasan sendiri tetap jalan.
 */
async function replyPaused(tx: Queryable, t: TokenRow, wf: LoadedWorkflow): Promise<boolean> {
  const trigger = wf.definition.steps.find((s) => s.kind === "trigger");
  if ((trigger?.config as { event?: string } | undefined)?.event === "message.replied") return false;
  if (!(await awaitingReply(tx, t.store_id, t.contact_id))) return false;
  if (isAfterSalesDefinition(wf.definition) || wf.definition.steps.some((s) => s.kind === "offer")) return true;
  return (await maybeOne(tx, "select 1 as x from deals where id = $1 and kind = 'after_sales'", [t.deal_id])) !== null;
}

/** Proses satu token: periksa wajib (STOP/bayar/kepemilikan), jatuh tempo, lalu jalankan sampai terhenti. */
export async function processToken(pool: Pool | PoolClient, tokenId: string, now: Date): Promise<ProcessResult> {
  const run = async (tx: Queryable): Promise<ProcessResult> => {
    const t = await maybeOne<TokenRow>(tx, `${TOKEN_SELECT} where ft.id = $1 and ft.state in ('active','waiting','held') for update of ft skip locked`, [tokenId]);
    if (!t) return { changed: false, status: "skipped" };
    const wf = await loadWorkflow(tx, t.workflow_id);
    const snap = await loadSnapshot(tx, t.store_id, t.deal_id, t.contact_id);
    const facts = factsFromSnapshot(snap, now);
    const paused = t.pipeline_status === "paused" || (await replyPaused(tx, t, wf));
    const token = toState(t);

    const sw = sweepDecision(wf.graph, token, facts, paused);
    let res: AdvanceResult;
    if (sw.cancel) {
      res = cancelToken(token, sw.cancel, now);
    } else if (paused) {
      return { changed: false, status: token.status };
    } else {
      const due = token.status === "active" || (token.resumeAt !== null && token.resumeAt.getTime() <= now.getTime()) || sw.wake !== undefined;
      if (!due) return { changed: false, status: token.status };
      res = advance(wf.graph, token, { now, facts, wake: sw.wake ?? null });
    }
    await persist(tx, t, wf, res, snap, now);
    return { changed: true, status: res.token.status };
  };
  return "release" in pool ? run(pool) : withTx(run, pool);
}

/** Batalkan token yang masih bisa mengirim pesan untuk satu kontak (STOP lintas alur). Memakai transaksi pemanggil. */
export async function cancelContactTokens(tx: Queryable, storeUuid: string, contactId: string, code: string, now: Date): Promise<number> {
  const list = await rows<TokenRow>(tx, `${TOKEN_SELECT} where ft.store_id = $1 and ft.contact_id = $2 and ft.state in ('active','waiting','held') for update of ft`, [storeUuid, contactId]);
  let n = 0;
  for (const t of list) {
    const wf = await loadWorkflow(tx, t.workflow_id);
    if (reachableMessages(wf.graph, t.step_key).length === 0) continue;
    const snap = await loadSnapshot(tx, t.store_id, t.deal_id, t.contact_id);
    await persist(tx, t, wf, cancelToken(toState(t), code, now), snap, now);
    n++;
  }
  return n;
}

/** Batalkan seluruh token aktif sebuah pipeline (aksi Batalkan sisa pekerjaan oleh pemilik). */
export async function cancelPipelineTokens(tx: Queryable, storeUuid: string, pipelineId: string, now: Date): Promise<number> {
  const list = await rows<TokenRow>(tx, `${TOKEN_SELECT} where ft.store_id = $1 and r.pipeline_id = $2 and ft.state in ('active','waiting','held') for update of ft`, [storeUuid, pipelineId]);
  for (const t of list) {
    const wf = await loadWorkflow(tx, t.workflow_id);
    const snap = await loadSnapshot(tx, t.store_id, t.deal_id, t.contact_id);
    await persist(tx, t, wf, cancelToken(toState(t), "PIPELINE_CANCELLED", now), snap, now);
  }
  // R-80: pesan yang sudah antre (termasuk dari peserta yang tokennya sudah selesai) tidak boleh keluar sesudah dibatalkan.
  await tx.query(
    `update messages set status = 'blocked', block_code = 'PIPELINE_CANCELLED', hold_code = null, updated_at = $3 where store_id = $1 and source = 'flow' and status = 'queued'
        and source_ref in (select ft.id::text from flow_tokens ft join runs r on r.id = ft.run_id where r.pipeline_id = $2)`,
    [storeUuid, pipelineId, now],
  );
  return list.length;
}

// ---- Run dan peluang ----

export interface RunStart {
  storeUuid: string;
  pipelineId: string;
  workflowId: string;
  triggerKey: string;
  contactId: string;
  dealId: string;
  now: Date;
  mode: "simulation" | "production";
}

/** Buat run dan token pertama. Kunci unik (pipeline, trigger_key) lintas versi mencegah run kedua. Null bila sudah ada. */
export async function startRun(tx: Queryable, s: RunStart): Promise<{ runId: string; tokenId: string } | null> {
  const run = await maybeOne<{ id: string }>(
    tx,
    `insert into runs (store_id, pipeline_id, workflow_id, trigger_key, mode, started_at)
     values ($1, $2, $3, $4, $5, $6) on conflict (pipeline_id, trigger_key) do nothing returning id`,
    [s.storeUuid, s.pipelineId, s.workflowId, s.triggerKey, s.mode, s.now],
  );
  if (!run) return null;
  const wf = await loadWorkflow(tx, s.workflowId);
  const init = initialToken(wf.graph, s.now);
  const tok = await maybeOne<{ id: string }>(
    tx,
    `insert into flow_tokens (store_id, run_id, workflow_id, deal_id, contact_id, current_step_id, participant_key, state, entered_step_at)
     values ($1, $2, $3, $4, $5, $6, $7, 'active', $8) returning id`,
    [s.storeUuid, run.id, s.workflowId, s.dealId, s.contactId, wf.stepIds.get(init.stepKey), `deal:${s.dealId}`, s.now],
  );
  return { runId: run.id, tokenId: tok!.id };
}

export interface DealSeed {
  storeUuid: string;
  contactId: string;
  pipelineId: string;
  orderId?: string | null;
  intentId?: string | null;
  now: Date;
}

/** Peluang akuisisi untuk order atau intent; dipakai ulang bila sudah ada (kunci unik intent/order hasil). */
export async function ensureAcquisitionDeal(tx: Queryable, d: DealSeed): Promise<string> {
  if (d.orderId) {
    const byOrder = await maybeOne<{ id: string }>(tx, "select id from deals where result_order_id = $1", [d.orderId]);
    if (byOrder) return byOrder.id;
  }
  if (d.intentId) {
    const byIntent = await maybeOne<{ id: string; result_order_id: string | null }>(tx, "select id, result_order_id from deals where intent_id = $1 for update", [d.intentId]);
    if (byIntent) {
      if (d.orderId && !byIntent.result_order_id) await tx.query("update deals set result_order_id = $2 where id = $1", [byIntent.id, d.orderId]);
      return byIntent.id;
    }
  }
  const o = d.orderId
    ? await maybeOne<{ paid_at: Date | null; invoice_total: string; payment_status: string; owner_id: string | null }>(
        tx,
        "select o.paid_at, o.invoice_total::text, o.payment_status, c.owner_id from orders o left join contacts c on c.id = o.contact_id where o.id = $1",
        [d.orderId],
      )
    : null;
  const intent = d.intentId ? await maybeOne<{ status: string }>(tx, "select status from intents where id = $1", [d.intentId]) : null;
  const paid = !!o?.paid_at;
  const stage = paid ? "menang" : o ? "menunggu_bayar" : intent?.status === "abandoned" ? "checkout_terhenti" : intent ? "checkout_aktif" : "prospek";
  const owner = o?.owner_id ?? (await maybeOne<{ owner_id: string | null }>(tx, "select owner_id from contacts where id = $1", [d.contactId]))?.owner_id ?? null;
  const created = await maybeOne<{ id: string }>(
    tx,
    `insert into deals (store_id, contact_id, owner_id, pipeline_id, kind, intent_id, result_order_id, stage, potential, opened_at, closed_at)
     values ($1, $2, $3, $4, 'acquisition', $5, $6, $7, $8, $9, $10) returning id`,
    [d.storeUuid, d.contactId, owner, d.pipelineId, d.intentId ?? null, d.orderId ?? null, stage, o ? toSafeInt(o.invoice_total) : 0, d.now, stage === "menang" ? o!.paid_at : null],
  );
  return created!.id;
}

/** Kartu after-sales: satu per order asal dan alur, tahap awal "akses aktif" sejak order lunas. Dipakai ulang bila sudah ada. */
export async function ensureAfterSalesDeal(tx: Queryable, d: { storeUuid: string; contactId: string; pipelineId: string; orderId: string; now: Date }): Promise<string> {
  const created = await maybeOne<{ id: string; opened_at: Date }>(
    tx,
    `insert into deals (store_id, contact_id, owner_id, pipeline_id, kind, origin_order_id, stage, potential, opened_at)
     select $1, $2, c.owner_id, $3, 'after_sales', o.id, 'akses_aktif', 0, o.paid_at from orders o join contacts c on c.id = $2 where o.id = $4
     on conflict (origin_order_id, pipeline_id) where kind = 'after_sales' do nothing returning id, opened_at`,
    [d.storeUuid, d.contactId, d.pipelineId, d.orderId],
  );
  if (created) {
    await tx.query("insert into stage_history (store_id, deal_id, source, previous_stage, next_stage, changed_at, reason) values ($1, $2, 'event', null, 'akses_aktif', $3, 'Akses produk aktif')", [d.storeUuid, created.id, created.opened_at]);
    await appendOutbox(tx, d.storeUuid, "contact", null);
    return created.id;
  }
  return (await maybeOne<{ id: string }>(tx, "select id from deals where origin_order_id = $1 and pipeline_id = $2 and kind = 'after_sales'", [d.orderId, d.pipelineId]))!.id;
}

/** Kartu after-sales ditutup (refund, STOP, manual): batalkan sisa langkah dan pesan yang masih antre untuk kartu itu. */
export async function cancelDealWork(tx: Queryable, storeUuid: string, dealId: string, now: Date): Promise<void> {
  const list = await rows<TokenRow>(tx, `${TOKEN_SELECT} where ft.store_id = $1 and ft.deal_id = $2 and ft.state in ('active','waiting','held') for update of ft`, [storeUuid, dealId]);
  for (const t of list) {
    const wf = await loadWorkflow(tx, t.workflow_id);
    await persist(tx, t, wf, cancelToken(toState(t), "AFTER_SALES_CLOSED", now), await loadSnapshot(tx, t.store_id, t.deal_id, t.contact_id), now);
  }
  await tx.query("update messages set status = 'blocked', block_code = 'AFTER_SALES_CLOSED', hold_code = null, updated_at = $3 where store_id = $1 and context->>'dealId' = $2 and status = 'queued'", [storeUuid, dealId, now]);
}

/** Sinkronkan tahap menang dengan bukti pembayaran (order hasil punya paid_at). Satu-satunya jalur ke tahap menang. */
export async function syncDealPayments(tx: Queryable, storeUuid: string, now: Date): Promise<number> {
  const r = await rows<{ id: string; stage: string; paid_at: Date }>(
    tx,
    `select d.id, d.stage, o.paid_at from deals d join orders o on o.id = d.result_order_id
      where d.store_id = $1 and d.kind = 'acquisition' and d.stage not in ('menang', 'hilang') and o.paid_at is not null for update of d`,
    [storeUuid],
  );
  for (const d of r) {
    await tx.query("update deals set stage = 'menang', closed_at = $2 where id = $1", [d.id, d.paid_at]);
    await tx.query(
      "insert into stage_history (store_id, deal_id, source, previous_stage, next_stage, changed_at, reason) values ($1, $2, 'event', $3, 'menang', $4, 'Pembayaran terverifikasi')",
      [storeUuid, d.id, d.stage, now],
    );
  }
  if (r.length) await appendOutbox(tx, storeUuid, "contact", null);
  return r.length;
}

/** Hubungkan intent yang sudah menjadi order ke peluangnya (order hasil). Tidak mengubah status bayar; menang tetap lewat paid_at. */
export async function linkIntentOrders(tx: Queryable, storeUuid: string, now: Date): Promise<number> {
  const r = await rows<{ id: string; prev: string; next: string }>(
    tx,
    `with t as (
       select d.id, d.stage as prev, o.id as order_id from deals d join orders o on o.store_id = d.store_id and o.intent_id = d.intent_id
        where d.store_id = $1 and d.kind = 'acquisition' and d.result_order_id is null and d.intent_id is not null
          and not exists (select 1 from deals x where x.result_order_id = o.id) for update of d
     ), u as (
       update deals d set result_order_id = t.order_id,
              stage = case when d.stage in ('prospek', 'checkout_aktif', 'checkout_terhenti') then 'menunggu_bayar' else d.stage end
         from t where d.id = t.id returning d.id, t.prev, d.stage as next
     ) select id, prev, next from u`,
    [storeUuid],
  );
  for (const d of r) {
    if (d.prev !== d.next) {
      await tx.query(
        "insert into stage_history (store_id, deal_id, source, previous_stage, next_stage, changed_at, reason) values ($1, $2, 'event', $3, $4, $5, 'Checkout menjadi order')",
        [storeUuid, d.id, d.prev, d.next, now],
      );
    }
  }
  return r.length;
}

// ---- Penemuan pemicu dan putaran pekerja ----

interface ActivePipeline {
  pipeline_id: string;
  workflow_id: string;
  trigger_kind: string | null;
  first_activated_at: Date;
  mode: "simulation" | "production" | null;
  product_ids: string[];
}

async function activePipelines(q: Queryable, storeUuid: string): Promise<ActivePipeline[]> {
  const r = await rows<{ pipeline_id: string; workflow_id: string; trigger_kind: string | null; first_activated_at: Date; mode: ActivePipeline["mode"]; trigger_cfg: { product_ids?: string[] } | null }>(
    q,
    `select p.id as pipeline_id, w.id as workflow_id, w.trigger_kind, p.first_activated_at, w.mode,
            (select s.config from steps s where s.workflow_id = w.id and s.kind = 'trigger' limit 1) as trigger_cfg
       from pipelines p join workflows w on w.pipeline_id = p.id and w.status = 'active'
      where p.store_id = $1 and p.status = 'active' and p.first_activated_at is not null`,
    [storeUuid],
  );
  return r.map((x) => ({ ...x, product_ids: x.trigger_cfg?.product_ids ?? [] }));
}

interface Candidate {
  key: string;
  contactId: string;
  orderId: string | null;
  intentId: string | null;
}

async function candidates(q: Queryable, storeUuid: string, p: ActivePipeline, now: Date): Promise<Candidate[]> {
  const kind = p.trigger_kind;
  const productFilter = p.product_ids.length > 0;
  const prodSql = productFilter ? "and exists (select 1 from order_items oi where oi.order_id = o.id and oi.product_id = any($5::uuid[]))" : "";
  const args = (extra: unknown[] = []) => [storeUuid, p.pipeline_id, p.first_activated_at, now, ...extra];
  if (kind === "order.created") {
    return (
      await rows<{ ext: string; contact_id: string; id: string }>(
        q,
        `select o.external_id as ext, o.contact_id, o.id from orders o
          where o.store_id = $1 and o.contact_id is not null and o.ordered_at >= $3 and o.ordered_at <= $4 ${prodSql}
            and not exists (select 1 from runs r where r.pipeline_id = $2 and r.trigger_key = 'order.created:' || o.external_id)
          order by o.ordered_at limit 200`,
        productFilter ? args([p.product_ids]) : args(),
      )
    ).map((r) => ({ key: `order.created:${r.ext}`, contactId: r.contact_id, orderId: r.id, intentId: null }));
  }
  if (kind === "order.paid" || kind === "access.granted") {
    return (
      await rows<{ ext: string; contact_id: string; id: string }>(
        q,
        `select o.external_id as ext, o.contact_id, o.id from orders o
          where o.store_id = $1 and o.contact_id is not null and o.paid_at is not null and o.paid_at >= $3 and o.paid_at <= $4 ${prodSql}
            and not exists (select 1 from runs r where r.pipeline_id = $2 and r.trigger_key = '${kind}:' || o.external_id)
          order by o.paid_at limit 200`,
        productFilter ? args([p.product_ids]) : args(),
      )
    ).map((r) => ({ key: `${kind}:${r.ext}`, contactId: r.contact_id, orderId: r.id, intentId: null }));
  }
  if (kind === "intent.abandoned") {
    return (
      await rows<{ ext: string; contact_id: string; id: string }>(
        q,
        `select i.external_id as ext, i.contact_id, i.id from intents i
          where i.store_id = $1 and i.contact_id is not null and i.status = 'abandoned' and coalesce(i.last_activity, i.created_at) >= $3 and coalesce(i.last_activity, i.created_at) <= $4
            and not exists (select 1 from runs r where r.pipeline_id = $2 and r.trigger_key = 'intent.abandoned:' || i.external_id)
          order by i.last_activity limit 200`,
        args(),
      )
    ).map((r) => ({ key: `intent.abandoned:${r.ext}`, contactId: r.contact_id, orderId: null, intentId: r.id }));
  }
  if (kind === "contact.created") {
    return (
      await rows<{ id: string }>(
        q,
        `select c.id from contacts c
          where c.store_id = $1 and c.first_seen >= $3 and c.first_seen <= $4
            and not exists (select 1 from runs r where r.pipeline_id = $2 and r.trigger_key = 'contact.created:' || c.id::text)
          order by c.first_seen limit 200`,
        args(),
      )
    ).map((r) => ({ key: `contact.created:${r.id}`, contactId: r.id, orderId: null, intentId: null }));
  }
  if (kind === "message.replied") {
    return (
      await rows<{ id: string; contact_id: string }>(
        q,
        `select x.id, x.contact_id from contact_replies x
          where x.store_id = $1 and x.received_at >= $3 and x.received_at <= $4
            and not exists (select 1 from runs r where r.pipeline_id = $2 and r.trigger_key = 'message.replied:' || x.id::text)
          order by x.received_at limit 200`,
        args(),
      )
    ).map((r) => ({ key: `message.replied:${r.id}`, contactId: r.contact_id, orderId: null, intentId: null }));
  }
  return [];
}

export interface TickStats {
  started: number;
  processed: number;
  dealsWon: number;
  /** Order hasil penawaran yang tertaut (U07) dan penawaran yang baru ditandai ambigu pada putaran ini. */
  offersLinked: number;
  offersAmbiguous: number;
}

/**
 * Satu putaran untuk satu toko dengan jam `now` (virtual atau nyata): temukan pemicu baru (tanpa backfill historis:
 * hanya yang terjadi sejak aktivasi pertama), sinkronkan tahap menang dengan bukti bayar, lalu proses token jatuh tempo.
 */
export async function runTick(pool: Pool, storeUuid: string, now: Date): Promise<TickStats> {
  const stats: TickStats = { started: 0, processed: 0, dealsWon: 0, offersLinked: 0, offersAmbiguous: 0 };

  // Tawaran Peta Produk yang pesannya sudah "terkirim" (perekam) menjadi ditawari sebelum atribusi order hasil.
  await withTx((tx) => markPetaOffered(tx, storeUuid), pool);

  // U07: order tujuan penawaran diklaim peluang lanjutan lebih dulu, sebelum pemicu akuisisi membuat kartu untuk order itu.
  const offer = await withTx((tx) => linkOfferOrders(tx, storeUuid, now), pool);
  stats.offersLinked = offer.linked;
  stats.offersAmbiguous = offer.ambiguous;

  for (const p of await activePipelines(pool, storeUuid)) {
    const list = await candidates(pool, storeUuid, p, now);
    if (!list.length) continue;
    const afterSales = isAfterSalesDefinition((await loadWorkflow(pool, p.workflow_id)).definition);
    for (const c of list) {
      const startedHere = await withTx(async (tx) => {
        const dealId = await dealForRun(tx, { storeUuid, pipelineId: p.pipeline_id, now }, c, afterSales, p.trigger_kind);
        const r = await startRun(tx, { storeUuid, pipelineId: p.pipeline_id, workflowId: p.workflow_id, triggerKey: c.key, contactId: c.contactId, dealId, now, mode: p.mode ?? "simulation" });
        if (r) await appendOutbox(tx, storeUuid, "pipeline", p.pipeline_id);
        return r !== null;
      }, pool as Pool);
      if (startedHere) stats.started++;
    }
  }

  await withTx((tx) => linkIntentOrders(tx, storeUuid, now), pool);
  stats.dealsWon = await withTx((tx) => syncDealPayments(tx, storeUuid, now), pool);
  // Refund/STOP menutup kartu sebelum token sempat berjalan lagi.
  const onCardLost = (tx: Queryable, dealId: string) => cancelDealWork(tx, storeUuid, dealId, now);
  await planProductMaps(pool, storeUuid, now, onCardLost);

  const due = await rows<{ id: string }>(
    pool,
    "select id from flow_tokens where store_id = $1 and state in ('active', 'waiting', 'held') order by resume_at nulls first, created_at limit 500",
    [storeUuid],
  );
  for (const t of due) {
    const r = await processToken(pool, t.id, now);
    if (r.changed) stats.processed++;
  }
  // Kartu yang baru menjadi kandidat pada putaran ini langsung dinilai tawarannya.
  await planProductMaps(pool, storeUuid, now, onCardLost);
  return stats;
}

async function dealForRun(tx: Queryable, s: { storeUuid: string; pipelineId: string; now: Date }, c: Candidate, afterSales: boolean, trigger: string | null): Promise<string> {
  if (trigger === "message.replied") {
    const open = await maybeOne<{ id: string }>(tx, "select id from deals where store_id = $1 and contact_id = $2 and closed_at is null order by (kind = 'acquisition'), opened_at desc limit 1", [s.storeUuid, c.contactId]);
    if (open) return open.id;
  }
  const dealId = await ensureAcquisitionDeal(tx, { ...s, contactId: c.contactId, orderId: c.orderId, intentId: c.intentId });
  // Peluang akuisisi tetap dibuat (data lama utuh); run after-sales berjalan di kartunya sendiri.
  return afterSales && c.orderId ? ensureAfterSalesDeal(tx, { ...s, contactId: c.contactId, orderId: c.orderId }) : dealId;
}
