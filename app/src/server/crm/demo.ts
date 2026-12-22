// CRM dan pipeline untuk APP_MODE=demo: seluruhnya in-memory per proses (hilang saat restart), data sintetis dari
// demo.json. Bentuk respons SAMA dengan implementasi PostgreSQL (contacts.ts, pipelines.ts, tasks.ts) sehingga UI
// tidak membedakan. Evaluator alur yang dipakai adalah modul murni yang sama (src/domain/pipeline/engine.ts).
// Tidak ada pesan keluar: efek pesan hanya dicatat sebagai riwayat langkah.

import { createHash } from "node:crypto";
import demoJson from "@/demo/demo.json";
import { DEMO_USERS } from "@/demo/users";
import { DEAL_KIND_LABEL, isAfterSalesDefinition, MANUAL_STAGES, stageAllowed } from "@/domain/pipeline/config";
import { parseTagCsv, tagImportResult } from "@/domain/tag-import";
import { awaitingReply, demoPlan, emptyMaps, ensureAfterSalesDeal, seedMaps, seedOfferProgress, type DMaps } from "./demo-maps";
import { advance, buildGraph, cancelToken, initialToken, isTerminal, reachableMessages, sweepDecision, type Graph } from "@/domain/pipeline/engine";
import { MESSAGE_TEMPLATES, PURPOSE_LABEL } from "@/domain/pipeline/messages";
import { SCENARIO_IDS, SCENARIO_LABEL, simulate as runSimulation } from "@/domain/pipeline/simulate";
import { blankDefinition, buildTemplate, TEMPLATES, type TemplateId } from "@/domain/pipeline/templates";
import { reasonText, TRIGGER_EVENTS, type AdvanceResult, type Definition, type Effect, type Fact, type FactField, type Facts, type TokenState } from "@/domain/pipeline/types";
import { definitionSchema, hasErrors, validateDefinition, type Issue } from "@/domain/pipeline/validate";
import type { z } from "zod";
import { ERASED_NAME, type ErasureRequest } from "@/domain/retention";
import type { DataRequestDto, DataRequestResult } from "@/types/ops";
import type { AuthContext } from "@/server/auth";
import { CrmError, initialsOf, isUuid, labelName, parseId } from "./common";
import type { actionSchema, createSchema, draftSchema, monitorSchema } from "./pipelines";
import { explain } from "./explain";
import { decideOfferLink, LINK_REASON_TEXT, type LinkReason } from "@/domain/pipeline/offer-link";
import type { listSchema, optOutSchema, tagImportSchema } from "./contacts";
import type { bulkSchema, stageSchema, taskCreateSchema, taskListSchema, taskPatchSchema } from "./tasks";

const SIM_STORE = "demo";
const MIN = 60_000;

export function detUuid(name: string): string {
  const h = createHash("sha1").update("ngajigaes-demo-crm:" + name).digest();
  h[6] = (h[6]! & 0x0f) | 0x50;
  h[8] = (h[8]! & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString("hex");
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}

// ---- Model ----

type Consent = "granted" | "none" | "revoked";
interface DContact { id: string; name: string; erasedAt?: Date; ownerId: string | null; consent: Consent; firstSeen: Date; tags: Set<string>; log: { id: string; purpose: string; status: string; source: string; hasProof: boolean; at: Date }[] }
export interface DOrder { id: string; ext: string; contactId: string; productId: string; orderedAt: Date; paidAt: Date | null; total: number }
interface DProduct { id: string; name: string; sku: string; price: number }
export interface DDeal {
  id: string; contactId: string; kind: "acquisition" | "upsell" | "cross_sell" | "after_sales"; stage: string; potential: number; openedAt: Date; closedAt: Date | null; lossReason: string | null;
  pipelineId: string | null; originOrder: string | null; resultOrder: string | null; targetProduct: string | null; ownerId: string | null;
  /** Produk asal sisi tangga (angka Peta Produk). */
  sourceProduct?: string | null;
  /** U07: tautan order hasil penawaran. */
  link?: { state: "linked" | "ambiguous"; reason: LinkReason | null; candidates: string[]; actualValue: number | null };
  history: { prev: string | null; next: string; at: Date; reason: string | null; source: string }[];
}
interface DTask { id: string; contactId: string; dealId: string | null; title: string; kind: string; status: "open" | "done" | "cancelled"; dueAt: Date | null; assigneeId: string | null; note: string | null; createdAt: Date; dedupe: string | null }
interface DVersion { id: string; version: number; status: "draft" | "active" | "superseded" | "retired"; revision: number; publishedAt: Date | null; note: string | null; updatedAt: Date; def: Definition }
interface DPipeline { id: string; name: string; kind: string; status: "draft" | "active" | "paused" | "archived"; pausedAt: Date | null; pauseReason: string | null; firstActivatedAt: Date | null; versions: DVersion[]; updatedAt: Date }
interface DToken { id: string; pipelineId: string; workflowId: string; dealId: string; contactId: string; state: TokenState; createdAt: Date }
interface DVisit { tokenId: string; stepKey: string; result: string; reason: string | null; port: string | null; to: string | null; enteredAt: Date; leftAt: Date }

export interface State {
  clock: Date;
  seq: number;
  contacts: Map<string, DContact>;
  orders: DOrder[];
  products: DProduct[];
  /** bundel -> komponen (CRM demo). */
  bundles: Map<string, string[]>;
  deals: Map<string, DDeal>;
  tasks: Map<string, DTask>;
  pipelines: Map<string, DPipeline>;
  tokens: Map<string, DToken>;
  visits: DVisit[];
  runKeys: Set<string>;
  dataRequests: DataRequestDto[];
  maps: DMaps;
}

const g = globalThis as { __ngCrmDemo?: State };

export const userUuid = (demoUserId: string): string => detUuid("user:" + demoUserId);
const CS_USER = userUuid("demo-cs");

type Raw = { products: { id: number; name: string; kind: string; price: number }[]; contacts: { id: number; name: string; consent: boolean }[]; orders: { id: string; date: string; product: number; contact: number; amount: number; status: "Lunas" | "Menunggu" }[]; tasks: { id: number; title: string; order: string; owner: string }[] };
const raw = demoJson as unknown as Raw;

function build(): State {
  // Jam demo CRM sengaja lebih awal dari jam penutupan P1 (23.59) agar Pantau berisi peserta yang masih menunggu.
  // Memajukan jam (Pengaturan/kontrol demo) menampilkan order berikutnya dan menjalankan alur.
  const clock = new Date("2026-12-15T07:20:00+07:00");
  const products: DProduct[] = raw.products.map((p) => ({ id: detUuid(`product:${p.id}`), name: p.name, sku: `SIM-DEMO-${p.id}`, price: p.price }));
  const contacts = new Map<string, DContact>();
  raw.contacts.forEach((c, i) => {
    const consent: Consent = c.consent ? (i % 41 === 7 ? "revoked" : "granted") : "none";
    const id = detUuid(`contact:${c.id}`);
    const firstSeen = new Date("2026-11-15T00:00:00Z");
    const log: DContact["log"] = [];
    if (consent !== "none") log.push({ id: detUuid(`consent:${c.id}:1`), purpose: "marketing", status: "granted", source: "form", hasProof: true, at: firstSeen });
    if (consent === "revoked") log.push({ id: detUuid(`consent:${c.id}:2`), purpose: "marketing", status: "revoked", source: "stop_reply", hasProof: true, at: new Date("2026-12-05T10:00:00+07:00") });
    contacts.set(id, { id, name: c.name, ownerId: null, consent, firstSeen, tags: new Set(), log });
  });

  const perDay = new Map<string, number>();
  const orders: DOrder[] = raw.orders.map((o) => {
    const n = perDay.get(o.date) ?? 0;
    perDay.set(o.date, n + 1);
    const orderedAt = new Date(new Date(`${o.date}T06:00:00+07:00`).getTime() + n * 10 * MIN);
    return {
      id: detUuid(`order:${o.id}`), ext: o.id, contactId: detUuid(`contact:${o.contact}`), productId: products[o.product]!.id, orderedAt,
      paidAt: o.status === "Lunas" ? new Date(orderedAt.getTime() + 3 * MIN) : null, total: o.amount,
    };
  });

  const s: State = {
    clock, seq: 1, contacts, orders, products,
    // Ngaji Pernikahan (kelas) sudah mencakup Istri Prioritas Allah: pemilik kelas memiliki produk itu lewat bundel.
    bundles: new Map([[products[2]!.id, [products[3]!.id]]]),
    deals: new Map(), tasks: new Map(), pipelines: new Map(), tokens: new Map(), visits: [], runKeys: new Set(), dataRequests: [], maps: emptyMaps(),
  };

  // Peluang akuisisi untuk setiap order: lunas = menang (bukti paid_at), menunggu = menunggu bayar.
  for (const o of orders) if (o.orderedAt <= clock) ensureDeal(s, o, null, o.orderedAt);

  // Tag operasional dan PIC.
  const paidBy = new Map<string, number>();
  for (const o of orders) if (o.paidAt && o.paidAt <= clock) paidBy.set(o.contactId, (paidBy.get(o.contactId) ?? 0) + 1);
  for (const c of contacts.values()) {
    if ((paidBy.get(c.id) ?? 0) >= 3) c.tags.add("pelanggan-setia");
  }
  for (const o of orders.filter((x) => x.orderedAt <= clock && !(x.paidAt && x.paidAt <= clock))) {
    const c = contacts.get(o.contactId)!;
    c.ownerId = CS_USER;
    c.tags.add("perlu-tindak-lanjut");
  }

  // Tugas dari demo.json, tenggat relatif terhadap jam demo.
  raw.tasks.forEach((t, i) => {
    const o = orders.find((x) => x.ext === t.order);
    if (!o || o.orderedAt > clock) return;
    const id = detUuid(`task:${t.id}`);
    s.tasks.set(id, {
      id, contactId: o.contactId, dealId: dealOf(s, o.id)?.id ?? null, title: t.title, kind: t.title.includes("pembayaran") ? "payment_check" : t.title.includes("izin") ? "consent_check" : "follow_up",
      status: "open", dueAt: new Date(clock.getTime() + (i % 3 === 0 ? -3 : i * 2) * 3_600_000), assigneeId: t.owner === "Nisa" ? CS_USER : null, note: null, createdAt: new Date(clock.getTime() - 26 * 3_600_000), dedupe: null,
    });
  });

  // Penawaran cross-sell contoh (pembeli Fiqih Thaharah yang belum memiliki Panduan Fiqih Umroh).
  const buyers = [...new Set(orders.filter((o) => o.paidAt && o.paidAt <= clock && o.productId === products[1]!.id).map((o) => o.contactId))]
    .filter((cid) => !ownedSet(s, cid, clock).has(products[4]!.id)).slice(0, 5);
  const stages = ["siap_ditawari", "ditawari", "berminat", "ditawari", "hilang"];
  buyers.forEach((cid, i) => {
    const origin = orders.find((o) => o.contactId === cid && o.paidAt && o.paidAt <= clock && o.productId === products[1]!.id)!;
    const id = detUuid(`deal:cross:${cid}`);
    const stage = stages[i]!;
    s.deals.set(id, {
      id, contactId: cid, kind: "cross_sell", stage, potential: products[4]!.price, openedAt: new Date(clock.getTime() - (i + 1) * 86_400_000), closedAt: stage === "hilang" ? clock : null,
      lossReason: stage === "hilang" ? "Tidak tertarik" : null, pipelineId: null, originOrder: origin.id, resultOrder: null, targetProduct: products[4]!.id, ownerId: null,
      history: [{ prev: null, next: stage, at: new Date(clock.getTime() - (i + 1) * 86_400_000), reason: "Penawaran dibuat oleh alur", source: "flow" }], sourceProduct: products[1]!.id,
    });
  });

  seedPipelines(s);
  // Data contoh bersifat riwayat: pesan tawaran dari seed tidak diantrekan untuk dikirim.
  const queuedBefore = flowMessages.length;
  seedMaps(s);
  demoPlan(s, clock);
  seedOfferProgress(s);
  demoPlan(s, clock); // pemenang contoh langsung mendapat tawaran berikutnya dalam antrean
  seedOfferProgress(s);
  flowMessages.length = queuedBefore;
  return s;
}

function state(): State {
  return (g.__ngCrmDemo ??= build());
}
export const demoState = (): State => state();

export function resetDemoCrm(): void {
  g.__ngCrmDemo = undefined;
  flowMessages = [];
}

// ---- Peluang dan kepemilikan ----

function dealOf(s: State, orderId: string): DDeal | undefined {
  for (const d of s.deals.values()) if (d.resultOrder === orderId) return d;
  return undefined;
}

function ensureDeal(s: State, o: DOrder, pipelineId: string | null, at: Date): DDeal {
  const hit = dealOf(s, o.id);
  if (hit) return hit;
  const paid = o.paidAt !== null && o.paidAt.getTime() <= s.clock.getTime();
  const id = detUuid(`deal:order:${o.id}`);
  const stage = paid ? "menang" : "menunggu_bayar";
  const d: DDeal = {
    id, contactId: o.contactId, kind: "acquisition", stage, potential: o.total, openedAt: o.orderedAt, closedAt: paid ? o.paidAt : null, lossReason: null,
    pipelineId, originOrder: null, resultOrder: o.id, targetProduct: null, ownerId: s.contacts.get(o.contactId)?.ownerId ?? null,
    history: [{ prev: null, next: stage, at: paid ? o.paidAt! : at, reason: paid ? "Pembayaran terverifikasi" : "Order dibuat", source: paid ? "event" : "system" }],
  };
  s.deals.set(id, d);
  return d;
}

/** Produk yang dimiliki: item order lunas (pada jam itu), diperluas lewat bundel. product -> {via bundel | null, order}. */
function ownedMap(s: State, contactId: string, now: Date): Map<string, { via: string | null; order: string }> {
  const out = new Map<string, { via: string | null; order: string }>();
  for (const o of s.orders) {
    if (o.contactId !== contactId || !o.paidAt || o.paidAt.getTime() > now.getTime()) continue;
    if (!out.has(o.productId) || out.get(o.productId)!.via) out.set(o.productId, { via: null, order: o.ext });
    const stack = [o.productId];
    const seen = new Set<string>();
    while (stack.length) {
      const b = stack.pop()!;
      if (seen.has(b)) continue;
      seen.add(b);
      for (const c of s.bundles.get(b) ?? []) {
        if (!out.has(c)) out.set(c, { via: o.productId, order: o.ext });
        stack.push(c);
      }
    }
  }
  return out;
}
export const ownedSet = (s: State, contactId: string, now: Date) => new Set(ownedMap(s, contactId, now).keys());

// ---- Fakta dan mesin ----

function factsFor(s: State, t: DToken, now: Date): Facts {
  const c = s.contacts.get(t.contactId)!;
  const deal = s.deals.get(t.dealId)!;
  const order = s.orders.find((o) => o.id === (deal.resultOrder ?? deal.originOrder));
  const owned = ownedSet(s, c.id, now);
  const known = (value: string | number | boolean): Fact => ({ state: "known", value });
  return {
    get(field: FactField, arg?: string): Fact {
      switch (field) {
        case "order.payment_status":
          if (!order) return { state: "unknown", reason: "Tidak ada order pada peluang ini" };
          return known(order.paidAt && order.paidAt.getTime() <= now.getTime() ? "paid" : "unpaid");
        case "order.amount":
          return order ? known(order.total) : { state: "unknown", reason: "Tidak ada order pada peluang ini" };
        case "intent.status":
          return { state: "unknown", reason: "Data checkout belum tersedia pada simulasi" };
        case "contact.marketing_consent":
          return known(c.consent);
        case "contact.owns_product":
          return known(owned.has((arg ?? "").toLowerCase()));
        case "contact.has_tag":
          return known(c.tags.has(arg ?? ""));
        case "deal.stage":
          return known(deal.stage);
        case "time.hour_wib":
          return known(new Date(now.getTime() + 7 * 3_600_000).getUTCHours());
      }
    },
    ref: (name) => (name === "order_created" ? (order?.orderedAt ?? null) : null),
  };
}

const graphs = new Map<string, Graph>();
function graphOf(v: DVersion): Graph {
  let gr = graphs.get(v.id + ":" + v.version);
  if (!gr || v.status === "draft") {
    gr = buildGraph(v.def);
    if (v.status !== "draft") graphs.set(v.id + ":" + v.version, gr);
  }
  return gr;
}
const versionOf = (p: DPipeline, workflowId: string): DVersion => p.versions.find((v) => v.id === workflowId)!;
const activeOf = (p: DPipeline) => p.versions.find((v) => v.status === "active");
const draftOf = (p: DPipeline) => p.versions.find((v) => v.status === "draft");

function apply(s: State, p: DPipeline, t: DToken, res: AdvanceResult, now: Date): void {
  for (const v of res.visits) s.visits.push({ tokenId: t.id, stepKey: v.stepKey, result: v.result, reason: v.reason, port: v.port, to: v.toStepKey, enteredAt: v.enteredAt, leftAt: v.leftAt });
  t.state = res.token;
  const deal = s.deals.get(t.dealId)!;
  for (const e of res.effects) effect(s, p, t, deal, e, now);
}

function effect(s: State, p: DPipeline, t: DToken, deal: DDeal, e: Effect, now: Date): void {
  const c = s.contacts.get(t.contactId)!;
  if (e.type === "task") {
    const key = `flow:${t.id}:${e.stepKey}`;
    if ([...s.tasks.values()].some((x) => x.dedupe === key)) return;
    const assignee = e.assignee === "deal_owner" ? (deal.ownerId ?? c.ownerId) : e.assignee;
    const id = detUuid(`task:${key}`);
    s.tasks.set(id, { id, contactId: c.id, dealId: deal.id, title: e.title, kind: e.kind, status: "open", dueAt: e.dueAt, assigneeId: assignee, note: null, createdAt: now, dedupe: key });
  } else if (e.type === "tag") {
    if (e.op === "add") c.tags.add(e.tag);
    else c.tags.delete(e.tag);
  } else if (e.type === "stage") {
    if (["menang", "hilang", "selesai"].includes(deal.stage) || deal.stage === e.stage || !stageAllowed(deal.kind, e.stage)) return;
    deal.history.push({ prev: deal.stage, next: e.stage, at: now, reason: e.reason ?? "Diubah oleh alur", source: "flow" });
    deal.stage = e.stage;
    if (e.stage === "selesai") deal.closedAt = now;
    if (e.stage === "hilang") {
      deal.closedAt = now;
      deal.lossReason = e.lossReason ?? "Ditutup oleh alur";
    }
  } else if (e.type === "message") {
    // P6: pesan alur diantrekan ke pengendali kirim (tiruan) oleh jembatan WooWa; di sini hanya dicatat.
    flowMessages.push({
      tokenId: t.id, pipelineId: p.id, stepKey: e.stepKey, contactId: c.id, dealId: deal.id, orderId: deal.resultOrder ?? deal.originOrder, purpose: e.purpose,
      templateKey: e.template.key, templateVersion: e.template.version, offerProductId: e.offerProductId ?? null, at: now, defer: isAfterSalesDefinition(versionOf(p, t.workflowId).def),
    });
  } else if (e.type === "offer") {
    const origin = deal.resultOrder ?? deal.originOrder;
    if (!origin) return;
    const exists = [...s.deals.values()].some((d) => d.originOrder === origin && d.targetProduct === e.targetProductId && d.kind === e.kind);
    if (exists) return;
    const id = detUuid(`deal:offer:${origin}:${e.targetProductId}`);
    s.deals.set(id, {
      id, contactId: c.id, kind: e.kind, stage: "siap_ditawari", potential: s.products.find((x) => x.id === e.targetProductId)?.price ?? 0, openedAt: now, closedAt: null, lossReason: null,
      pipelineId: p.id, originOrder: origin, resultOrder: null, targetProduct: e.targetProductId, sourceProduct: e.sourceProductId, ownerId: deal.ownerId, history: [{ prev: null, next: "siap_ditawari", at: now, reason: "Penawaran dibuat oleh alur", source: "flow" }],
    });
  }
}

/** Balasan WA menahan alur after-sales dan alur penawaran sampai tugas "Balas pelanggan" selesai. */
function replyPaused(s: State, t: DToken, def: Definition): boolean {
  if (triggerOf(def) === "message.replied" || !awaitingReply(s, t.contactId)) return false;
  return isAfterSalesDefinition(def) || def.steps.some((x) => x.kind === "offer") || s.deals.get(t.dealId)?.kind === "after_sales";
}

function processToken(s: State, t: DToken, now: Date): boolean {
  if (isTerminal(t.state)) return false;
  const p = s.pipelines.get(t.pipelineId)!;
  const v = versionOf(p, t.workflowId);
  const gr = graphOf(v);
  const facts = factsFor(s, t, now);
  const paused = p.status === "paused" || replyPaused(s, t, v.def);
  const sw = sweepDecision(gr, t.state, facts, paused);
  if (sw.cancel) {
    apply(s, p, t, cancelToken(t.state, sw.cancel, now), now);
    return true;
  }
  if (paused) return false;
  const due = t.state.status === "active" || (t.state.resumeAt !== null && t.state.resumeAt.getTime() <= now.getTime()) || sw.wake !== undefined;
  if (!due) return false;
  apply(s, p, t, advance(gr, t.state, { now, facts, wake: sw.wake ?? null }), now);
  return true;
}

function discover(s: State, now: Date): number {
  let started = 0;
  for (const p of s.pipelines.values()) {
    const v = activeOf(p);
    if (!v || p.status !== "active" || !p.firstActivatedAt) continue;
    const trig = v.def.steps.find((x) => x.kind === "trigger");
    const ev = (trig?.config as { event?: string } | undefined)?.event;
    const productIds = ((trig?.config as { product_ids?: string[] } | undefined)?.product_ids ?? []).map((x) => x.toLowerCase());
    for (const o of s.orders) {
      let at: Date | null = null;
      if (ev === "order.created") at = o.orderedAt;
      else if ((ev === "order.paid" || ev === "access.granted") && o.paidAt) at = o.paidAt;
      if (!at || at.getTime() < p.firstActivatedAt.getTime() || at.getTime() > now.getTime()) continue;
      if (productIds.length && !productIds.includes(o.productId.toLowerCase())) continue;
      const key = `${p.id}|${ev}:${o.ext}`;
      if (s.runKeys.has(key)) continue;
      s.runKeys.add(key);
      const acquisition = ensureDeal(s, o, p.id, at);
      const deal = isAfterSalesDefinition(v.def) ? ensureAfterSalesDeal(s, o, p.id, at) : acquisition;
      startToken(s, p, v, key, deal, at);
      started++;
    }
    if (ev !== "message.replied") continue;
    for (const r of s.maps.replies) {
      const key = `${p.id}|${ev}:${r.id}`;
      if (r.at.getTime() < p.firstActivatedAt.getTime() || r.at.getTime() > now.getTime() || s.runKeys.has(key)) continue;
      const mine = [...s.deals.values()].filter((d) => d.contactId === r.contactId && !d.closedAt);
      const deal = mine.find((d) => d.kind !== "acquisition") ?? mine[0] ?? [...s.deals.values()].find((d) => d.contactId === r.contactId);
      if (!deal) continue;
      s.runKeys.add(key);
      startToken(s, p, v, key, deal, r.at);
      started++;
    }
  }
  return started;
}

function startToken(s: State, p: DPipeline, v: DVersion, key: string, deal: DDeal, at: Date): void {
  const id = detUuid(`token:${key}`);
  const tok: DToken = { id, pipelineId: p.id, workflowId: v.id, dealId: deal.id, contactId: deal.contactId, state: initialToken(graphOf(v), at), createdAt: at };
  s.tokens.set(id, tok);
  processToken(s, tok, at);
}

function syncPayments(s: State, now: Date): void {
  for (const d of s.deals.values()) {
    if (d.kind !== "acquisition" || d.stage === "menang" || d.stage === "hilang" || !d.resultOrder) continue;
    const o = s.orders.find((x) => x.id === d.resultOrder);
    if (o?.paidAt && o.paidAt.getTime() <= now.getTime()) {
      d.history.push({ prev: d.stage, next: "menang", at: now, reason: "Pembayaran terverifikasi", source: "event" });
      d.stage = "menang";
      d.closedAt = o.paidAt;
    }
  }
}

/** U07: order lunas berisi produk tujuan dalam masa berlaku penawaran ditautkan ke peluang lanjutan (tepat satu kandidat), selainnya ditandai ambigu. */
function linkOffers(s: State, now: Date): { linked: number; ambiguous: number } {
  const stats = { linked: 0, ambiguous: 0 };
  for (const d of s.deals.values()) {
    if (d.kind === "acquisition" || d.resultOrder || !d.targetProduct || (d.stage !== "ditawari" && d.stage !== "berminat")) continue;
    const offered = d.history.find((h) => h.next === "ditawari" || h.next === "berminat");
    if (!offered) continue;
    const candidates = s.orders
      .filter((o) => o.contactId === d.contactId && o.productId === d.targetProduct && o.paidAt !== null && o.paidAt.getTime() <= now.getTime())
      .map((o) => ({ orderId: o.id, paidAt: o.paidAt!, targetValue: o.total, takenByOtherDeal: [...s.deals.values()].some((x) => x !== d && x.resultOrder === o.id) }));
    const expiresAt = s.maps.queue.find((q) => q.offerDealId === d.id)?.expiresAt;
    const r = decideOfferLink({ offeredAt: offered.at, validHours: expiresAt ? (expiresAt.getTime() - offered.at.getTime()) / 3_600_000 : null, originOrderId: d.originOrder, candidates });
    if (r.kind === "linked") {
      d.history.push({ prev: d.stage, next: "menang", at: now, reason: "Order hasil penawaran terverifikasi", source: "event" });
      d.stage = "menang";
      d.closedAt = r.paidAt;
      d.resultOrder = r.orderId;
      d.link = { state: "linked", reason: null, candidates: [], actualValue: r.actualValue };
      stats.linked++;
    } else if (r.kind === "ambiguous") {
      const had = d.link?.state === "ambiguous" && d.link.reason === r.reason;
      d.link = { state: "ambiguous", reason: r.reason, candidates: r.orderIds, actualValue: null };
      if (!had) stats.ambiguous++;
    }
  }
  return stats;
}

export function demoTick(now: Date): { started: number; processed: number; offersLinked: number; offersAmbiguous: number } {
  const s = state();
  const offer = linkOffers(s, now); // sebelum kartu akuisisi dibuat untuk order tujuan (PRD 10)
  for (const o of s.orders) if (o.orderedAt <= now) ensureDeal(s, o, null, o.orderedAt);
  const started = discover(s, now);
  syncPayments(s, now);
  demoPlan(s, now); // refund/STOP menutup kartu sebelum token berjalan
  let processed = 0;
  for (const t of s.tokens.values()) if (processToken(s, t, now)) processed++;
  demoPlan(s, now); // kartu yang baru menjadi kandidat langsung dinilai
  return { started, processed, offersLinked: offer.linked, offersAmbiguous: offer.ambiguous };
}

function seedPipelines(s: State): void {
  const mk = (name: string, kind: string, def: Definition, status: DVersion["status"], key: string): DPipeline => {
    const id = detUuid("pipeline:" + key);
    const v: DVersion = { id: detUuid("wf:" + key + ":1"), version: 1, status, revision: 1, publishedAt: status === "draft" ? null : new Date("2026-12-14T00:00:00+07:00"), note: null, updatedAt: s.clock, def };
    const p: DPipeline = { id, name, kind, status: status === "active" ? "active" : "draft", pausedAt: null, pauseReason: null, firstActivatedAt: status === "active" ? new Date("2026-12-14T00:00:00+07:00") : null, versions: [v], updatedAt: s.clock };
    s.pipelines.set(id, p);
    return p;
  };
  const [, p1, , p3, p4] = s.products;
  const assignee = CS_USER;
  mk("Pengingat pembayaran", "payment_reminder", buildTemplate("payment_reminder", { assignee_id: assignee }), "active", "payment_reminder");
  mk("Checkout terhenti", "checkout_recovery", buildTemplate("checkout_recovery", { assignee_id: assignee }), "draft", "checkout_recovery");
  mk("Upsell paket", "upsell", buildTemplate("upsell", { source_product_id: p3!.id, target_product_id: s.products[2]!.id, assignee_id: assignee }), "draft", "upsell");
  mk("Cross-sell produk", "cross_sell", buildTemplate("cross_sell", { source_product_id: p1!.id, target_product_id: p4!.id, assignee_id: assignee }), "draft", "cross_sell");
  // Jalankan jam virtual dari aktivasi sampai jam demo agar Pantau berisi peserta nyata (hasil evaluator, bukan angka karangan).
  const stepMs = 10 * MIN;
  const end = s.clock;
  const keep = s.clock;
  for (let t = new Date("2026-12-14T00:00:00+07:00").getTime(); t <= end.getTime(); t += stepMs) {
    s.clock = new Date(t);
    discover(s, s.clock);
    syncPayments(s, s.clock);
    for (const tok of s.tokens.values()) processToken(s, tok, s.clock);
  }
  s.clock = keep;
  discover(s, keep);
  for (const tok of s.tokens.values()) processToken(s, tok, keep);
}

// ---- Util dan validasi ----

const triggerOf = (d: Definition): string | null => {
  const ev = (d.steps.find((x) => x.kind === "trigger")?.config as { event?: string } | undefined)?.event;
  return ev && (TRIGGER_EVENTS as readonly string[]).includes(ev) ? ev : null;
};
const clone = <T>(x: T): T => structuredClone(x);

function pipelineOf(s: State, rawId: string): DPipeline {
  const p = s.pipelines.get(parseId(rawId, "Alur"));
  if (!p) throw new CrmError(404, "NOT_FOUND", "Alur tidak ditemukan.");
  return p;
}

function demoIssues(s: State, p: DPipeline, def: Definition): Issue[] {
  const issues: Issue[] = [];
  const push = (code: string, step_key: string, message: string) => issues.push({ code, level: "error", step_key, port: null, message });
  const prod = new Set(s.products.map((x) => x.id.toLowerCase()));
  const users = new Set(DEMO_USERS.map((u) => userUuid(u.id).toLowerCase()));
  const ids = (v: unknown): string[] => (Array.isArray(v) ? v.filter(isUuid) : isUuid(v) ? [v] : []);
  for (const st of def.steps) {
    const c = st.config as Record<string, unknown>;
    const refs: string[] = [];
    if (st.kind === "trigger") refs.push(...ids(c.product_ids));
    if (st.kind === "offer") refs.push(...ids([c.source_product_id, c.target_product_id]));
    if (st.kind === "message") refs.push(...ids(c.offer_product_id));
    if (st.kind === "condition") for (const r of (c.rules as { field?: string; value?: unknown }[]) ?? []) if (r.field === "contact.owns_product") refs.push(...ids(r.value));
    if (refs.some((x) => !prod.has(x.toLowerCase()))) push("PRODUCT_MISSING", st.step_key, "Produk yang dipilih tidak ditemukan di katalog.");
    if (st.kind === "task" && isUuid(c.assignee_id) && !users.has(c.assignee_id.toLowerCase())) push("ASSIGNEE_NO_ACCESS", st.step_key, "PIC tugas tidak punya akses ke toko ini.");
  }
  const trig = triggerOf(def);
  const purposes = new Map<string, string>();
  for (const st of def.steps) if (st.kind === "message") purposes.set(String((st.config as { purpose?: string }).purpose), st.step_key);
  if (trig) {
    for (const o of s.pipelines.values()) {
      const a = activeOf(o);
      if (o.id === p.id || !a || !(o.status === "active" || o.status === "paused") || triggerOf(a.def) !== trig) continue;
      for (const st of a.def.steps) {
        if (st.kind !== "message") continue;
        const mine = purposes.get(String((st.config as { purpose?: string }).purpose));
        if (mine) push("CONFLICT_OTHER_PIPELINE", mine, `Alur aktif "${o.name}" sudah mengirim pesan ${PURPOSE_LABEL[(st.config as { purpose: keyof typeof PURPOSE_LABEL }).purpose] ?? "yang sama"} untuk pemicu yang sama.`);
      }
    }
  }
  return issues;
}

type Part = { running: number; done: number; cancelled: number };
function participantsOf(s: State, match: (t: DToken) => boolean): Part {
  const r: Part = { running: 0, done: 0, cancelled: 0 };
  for (const t of s.tokens.values()) {
    if (!match(t)) continue;
    if (t.state.status === "done") r.done++;
    else if (t.state.status === "cancelled" || t.state.status === "failed") r.cancelled++;
    else r.running++;
  }
  return r;
}

const verRow = (s: State, p: DPipeline, v: DVersion) => ({
  id: v.id, version: v.version, status: v.status, revision: v.revision, published_at: v.publishedAt?.toISOString() ?? null, change_note: v.note, updated_at: v.updatedAt.toISOString(),
  participants: participantsOf(s, (t) => t.workflowId === v.id && t.pipelineId === p.id),
});

// ---- Pipeline ----

export function listPipelines() {
  const s = state();
  return {
    pipelines: [...s.pipelines.values()].filter((p) => p.status !== "archived").map((p) => ({
      id: p.id, name: p.name, kind: p.kind, status: p.status, active_version: activeOf(p)?.version ?? null, draft_version: draftOf(p)?.version ?? null,
      trigger_kind: triggerOf((activeOf(p) ?? draftOf(p) ?? p.versions[0]!).def), participants: participantsOf(s, (t) => t.pipelineId === p.id), updated_at: p.updatedAt.toISOString(),
    })),
    templates: TEMPLATES,
    scenarios: SCENARIO_IDS.map((id) => ({ id, ...SCENARIO_LABEL[id] })),
  };
}

export function crmOptions() {
  const s = state();
  return {
    products: s.products.map((p) => ({ id: p.id, name: p.name, sku: p.sku })).sort((a, b) => a.name.localeCompare(b.name)),
    users: DEMO_USERS.map((u) => ({ id: userUuid(u.id), name: u.name })),
    message_templates: MESSAGE_TEMPLATES.map((t) => ({ key: t.key, version: t.version, purpose: t.purpose, title: t.title, body: t.body, variables: Object.fromEntries(Object.entries(t.variables).map(([k, v]) => [k, [...v]])) })),
  };
}

export function getPipeline(rawId: string) {
  const s = state();
  const p = pipelineOf(s, rawId);
  const draft = draftOf(p);
  const active = activeOf(p);
  const target = (draft ?? active)?.def ?? null;
  return {
    pipeline: { id: p.id, name: p.name, kind: p.kind, status: p.status, paused_at: p.pausedAt?.toISOString() ?? null, pause_reason: p.pauseReason },
    versions: [...p.versions].sort((a, b) => b.version - a.version).map((v) => verRow(s, p, v)),
    draft: draft ? { ...verRow(s, p, draft), definition: clone(draft.def) } : null,
    active: active ? { ...verRow(s, p, active), definition: clone(active.def) } : null,
    issues: target ? validateDefinition(target) : [],
    options: crmOptions(),
  };
}

export function createPipeline(input: z.output<typeof createSchema>) {
  const s = state();
  let def: Definition;
  let kind = "custom";
  if (input.copy_from) {
    const src = pipelineOf(s, input.copy_from);
    def = clone((draftOf(src) ?? activeOf(src) ?? src.versions[0]!).def);
    kind = src.kind;
  } else if (input.definition) def = clone(input.definition as Definition);
  else if (input.template && input.template !== "blank") {
    kind = TEMPLATES.find((t) => t.id === input.template)!.kind;
    def = buildTemplate(input.template as TemplateId, input.params ?? {});
  } else def = blankDefinition();
  const id = detUuid(`pipeline:new:${s.seq++}:${input.name}`);
  const v: DVersion = { id: detUuid(`wf:${id}:1`), version: 1, status: "draft", revision: 1, publishedAt: null, note: null, updatedAt: s.clock, def };
  s.pipelines.set(id, { id, name: input.name, kind, status: "draft", pausedAt: null, pauseReason: null, firstActivatedAt: null, versions: [v], updatedAt: s.clock });
  return { id, workflow_id: v.id, version: 1, revision: 1 };
}

export function newDraft(rawId: string) {
  const s = state();
  const p = pipelineOf(s, rawId);
  const ex = draftOf(p);
  if (ex) return { id: ex.id, version: ex.version, revision: ex.revision, created: false };
  const base = activeOf(p) ?? [...p.versions].sort((a, b) => b.version - a.version)[0]!;
  const ver = Math.max(...p.versions.map((v) => v.version)) + 1;
  const v: DVersion = { id: detUuid(`wf:${p.id}:${ver}:${s.seq++}`), version: ver, status: "draft", revision: 1, publishedAt: null, note: null, updatedAt: s.clock, def: clone(base.def) };
  p.versions.push(v);
  return { id: v.id, version: ver, revision: 1, created: true };
}

export function saveDraft(rawId: string, input: z.output<typeof draftSchema>) {
  const s = state();
  const p = pipelineOf(s, rawId);
  const d = draftOf(p);
  if (!d) throw new CrmError(409, "NO_DRAFT", "Tidak ada draf yang bisa diubah. Buat draf baru dari versi aktif.");
  if (d.revision !== input.revision) {
    throw new CrmError(409, "REVISION_CONFLICT", "Draf sudah diubah di tempat lain. Muat versi terbaru atau simpan salinan.", { current_revision: d.revision, saved_at: d.updatedAt.toISOString(), options: ["reload", "save_copy"] });
  }
  d.def = clone({ steps: input.steps, edges: input.edges } as Definition);
  d.revision += 1;
  d.updatedAt = new Date();
  p.updatedAt = d.updatedAt;
  return { revision: d.revision, saved_at: d.updatedAt.toISOString(), issues: [...validateDefinition(d.def), ...demoIssues(s, p, d.def)] };
}

export function renamePipeline(rawId: string, name: string) {
  const p = pipelineOf(state(), rawId);
  const clean = name.trim();
  if (!clean || clean.length > 120) throw new CrmError(422, "VALIDATION", "Nama alur 1–120 karakter.");
  p.name = clean;
  return { ok: true };
}

function target(s: State, p: DPipeline, source?: "draft" | "active"): DVersion {
  const v = source === "draft" ? draftOf(p) : source === "active" ? activeOf(p) : (draftOf(p) ?? activeOf(p));
  if (!v) throw new CrmError(404, "NOT_FOUND", "Belum ada versi yang bisa diperiksa.");
  return v;
}

export function validatePipeline(rawId: string, input: z.output<typeof actionSchema>) {
  const s = state();
  const p = pipelineOf(s, rawId);
  const v = target(s, p, input.source);
  const issues = [...validateDefinition(v.def), ...demoIssues(s, p, v.def)];
  return { valid: !hasErrors(issues), issues, revision: v.revision, status: v.status };
}

export function simulatePipeline(rawId: string, input: z.output<typeof actionSchema>) {
  const s = state();
  const p = pipelineOf(s, rawId);
  const def = input.definition ? (input.definition as Definition) : target(s, p, input.source).def;
  return { result: runSimulation(def, input.scenario ?? "baseline"), issues: validateDefinition(def) };
}

let idemSeen = new Map<string, number>();

export function activatePipeline(rawId: string, input: z.output<typeof actionSchema>, key: string | null) {
  const s = state();
  const p = pipelineOf(s, rawId);
  if (key) {
    const done = idemSeen.get(`${p.id}:${key}`);
    if (done) return { replayed: true, version: done, status: p.status };
  }
  const d = draftOf(p);
  if (!d) throw new CrmError(409, "NO_DRAFT", "Tidak ada draf untuk diaktifkan. Mungkin sudah diaktifkan dari layar lain.");
  if (input.revision !== undefined && input.revision !== d.revision) {
    throw new CrmError(409, "REVISION_CONFLICT", "Draf berubah setelah Anda meninjaunya. Tinjau ulang sebelum mengaktifkan.", { current_revision: d.revision });
  }
  const issues = [...validateDefinition(d.def), ...demoIssues(s, p, d.def)];
  if (hasErrors(issues)) throw new CrmError(422, "VALIDATION_FAILED", "Aktivasi ditolak. Perbaiki blok yang ditandai. Versi aktif sebelumnya tetap berjalan.", { issues });
  const prev = activeOf(p);
  const running = prev ? participantsOf(s, (t) => t.workflowId === prev.id).running : 0;
  if (prev) prev.status = "superseded";
  d.status = "active";
  d.publishedAt = s.clock;
  d.note = input.reason ?? null;
  p.firstActivatedAt ??= s.clock;
  if (p.status !== "paused") p.status = "active";
  p.updatedAt = new Date();
  if (key) idemSeen.set(`${p.id}:${key}`, d.version);
  return { replayed: false, version: d.version, previous_version: prev?.version ?? null, participants_in_previous: running, status: p.status };
}

export function pausePipeline(rawId: string, reason: string | undefined) {
  const p = pipelineOf(state(), rawId);
  if (!reason) throw new CrmError(422, "VALIDATION", "Isi alasan menjeda alur.");
  if (p.status !== "active") throw new CrmError(409, "BAD_STATE", p.status === "paused" ? "Alur sudah dijeda." : "Hanya alur aktif yang bisa dijeda.");
  p.status = "paused";
  p.pausedAt = state().clock;
  p.pauseReason = reason;
  return { status: "paused" as const };
}

export function resumePipeline(rawId: string) {
  const s = state();
  const p = pipelineOf(s, rawId);
  if (p.status !== "paused") throw new CrmError(409, "BAD_STATE", "Alur tidak sedang dijeda.");
  p.status = "active";
  p.pausedAt = null;
  p.pauseReason = null;
  let n = 0;
  for (const t of s.tokens.values()) if (t.pipelineId === p.id && processToken(s, t, s.clock)) n++;
  return { status: "active" as const, reevaluated: n };
}

export function cancelPipeline(rawId: string, reason: string | undefined) {
  const s = state();
  const p = pipelineOf(s, rawId);
  if (!reason) throw new CrmError(422, "VALIDATION", "Isi alasan membatalkan sisa pekerjaan.");
  let n = 0;
  for (const t of s.tokens.values()) {
    if (t.pipelineId !== p.id || isTerminal(t.state)) continue;
    apply(s, p, t, cancelToken(t.state, "PIPELINE_CANCELLED", s.clock), s.clock);
    n++;
  }
  return { cancelled: n };
}

export function rollbackPipeline(rawId: string, targetVersion: number | undefined, reason: string | undefined) {
  const s = state();
  const p = pipelineOf(s, rawId);
  if (!targetVersion) throw new CrmError(422, "VALIDATION", "Pilih versi tujuan.");
  if (!reason) throw new CrmError(422, "VALIDATION", "Isi alasan mengembalikan versi.");
  const v = p.versions.find((x) => x.version === targetVersion);
  if (!v) throw new CrmError(404, "NOT_FOUND", "Versi tidak ditemukan.");
  if (v.status !== "superseded") throw new CrmError(409, "BAD_STATE", "Hanya versi lama (diganti) yang dapat dikembalikan.");
  const issues = [...validateDefinition(v.def), ...demoIssues(s, p, v.def)];
  if (hasErrors(issues)) throw new CrmError(422, "VALIDATION_FAILED", "Versi tujuan tidak lagi valid.", { issues });
  const cur = activeOf(p);
  if (cur) cur.status = "superseded";
  v.status = "active";
  if (p.status !== "paused") p.status = "active";
  p.firstActivatedAt ??= s.clock;
  return { version: targetVersion, previous_version: cur?.version ?? null };
}

export function monitorPipeline(ctx: AuthContext, rawId: string, input: z.output<typeof monitorSchema>) {
  const s = state();
  const p = pipelineOf(s, rawId);
  const pick = input.version ? p.versions.find((v) => v.version === input.version) : (activeOf(p) ?? [...p.versions].sort((a, b) => b.version - a.version)[0]);
  if (!pick) throw new CrmError(404, "NOT_FOUND", "Versi tidak ditemukan.");
  const toks = [...s.tokens.values()].filter((t) => t.workflowId === pick.id);
  const steps: Record<string, { running: number; waiting: number; held: number; done: number; cancelled: number; oldest_wait_at: string | null }> = {};
  for (const st of pick.def.steps) steps[st.step_key] = { running: 0, waiting: 0, held: 0, done: 0, cancelled: 0, oldest_wait_at: null };
  for (const t of toks) {
    const row = steps[t.state.stepKey];
    if (!row) continue;
    const k = t.state.status;
    if (k === "active") row.running++;
    else if (k === "waiting") row.waiting++;
    else if (k === "held") row.held++;
    else if (k === "done") row.done++;
    else row.cancelled++;
    if ((k === "waiting" || k === "held") && (!row.oldest_wait_at || t.state.enteredAt.toISOString() < row.oldest_wait_at)) row.oldest_wait_at = t.state.enteredAt.toISOString();
  }
  const tokIds = new Set(toks.map((t) => t.id));
  const edgeCounts = new Map<string, number>();
  for (const v of s.visits) if (tokIds.has(v.tokenId) && v.port && v.to) edgeCounts.set(`${v.stepKey}:${v.port}`, (edgeCounts.get(`${v.stepKey}:${v.port}`) ?? 0) + 1);
  const outcomes = new Map<string, { state: string; outcome: string | null; count: number }>();
  for (const t of toks) {
    if (!isTerminal(t.state)) continue;
    const k = `${t.state.status}:${t.state.outcome}`;
    const o = outcomes.get(k) ?? { state: t.state.status, outcome: t.state.outcome, count: 0 };
    o.count++;
    outcomes.set(k, o);
  }
  let participants: ReturnType<typeof partRow>[] = [];
  let next: number | null = null;
  const partRow = (t: DToken) => {
    const c = s.contacts.get(t.contactId)!;
    const e = explain({ state: t.state.status, outcome: t.state.outcome, wait_kind: t.state.waitKind, recheck_count: t.state.recheckCount }, p.status === "paused");
    const name = labelName(ctx, c.name);
    return {
      token_id: t.id, contact_id: t.contactId, name, initials: initialsOf(name), deal_stage: s.deals.get(t.dealId)!.stage, state: t.state.status, step_key: t.state.stepKey,
      entered_at: t.state.enteredAt.toISOString(), resume_at: t.state.resumeAt?.toISOString() ?? null, wait_kind: t.state.waitKind, recheck_count: t.state.recheckCount,
      reason_code: e.code, reason: e.text, version: pick.version,
    };
  };
  if (input.step) {
    if (!steps[input.step]) throw new CrmError(404, "NOT_FOUND", "Blok tidak ditemukan pada versi ini.");
    const list = toks.filter((t) => t.state.stepKey === input.step).sort((a, b) => b.state.enteredAt.getTime() - a.state.enteredAt.getTime() || (a.id < b.id ? -1 : 1));
    participants = list.slice(input.cursor, input.cursor + input.limit).map(partRow);
    next = list.length > input.cursor + input.limit ? input.cursor + input.limit : null;
  }
  return {
    pipeline: { id: p.id, name: p.name, status: p.status, paused_at: p.pausedAt?.toISOString() ?? null, pause_reason: p.pauseReason },
    version: { id: pick.id, version: pick.version, status: pick.status },
    versions: [...p.versions].sort((a, b) => b.version - a.version).map((v) => verRow(s, p, v)),
    definition: clone(pick.def),
    steps,
    edges: pick.def.edges.map((e) => ({ from: e.from, to: e.to, port: e.port, count: edgeCounts.get(`${e.from}:${e.port}`) ?? 0 })),
    outcomes: [...outcomes.values()].sort((a, b) => b.count - a.count).map((o) => ({ ...o, reason: reasonText(o.outcome ?? o.state) })),
    participants,
    next_cursor: next,
    denominators: { edge_counts: "jumlah lintasan (token) pada garis, bukan kontak unik", step_counts: "Peserta di blok saat ini menurut status" },
  };
}

// ---- Kontak ----

const money = (n: number) => String(n);
const consentOf = (c: DContact): Consent => c.consent;

export function listContacts(ctx: AuthContext, input: z.output<typeof listSchema>) {
  const s = state();
  let list = [...s.contacts.values()];
  if (input.tab === "active") list = list.filter((c) => c.consent === "granted");
  if (input.tab === "inactive") list = list.filter((c) => c.consent !== "granted");
  if (input.q) {
    const q = input.q.toLowerCase();
    const byOrder = new Set(s.orders.filter((o) => o.orderedAt <= s.clock && o.ext.toLowerCase().includes(q)).map((o) => o.contactId));
    list = list.filter((c) => c.name.toLowerCase().includes(q) || byOrder.has(c.id));
  }
  list.sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1));
  const page = list.slice(input.cursor, input.cursor + input.limit);
  return {
    items: page.map((c) => {
      const paid = s.orders.filter((o) => o.contactId === c.id && o.paidAt && o.paidAt <= s.clock);
      const name = labelName(ctx, c.name);
      const owner = c.ownerId ? DEMO_USERS.find((u) => userUuid(u.id) === c.ownerId) : null;
      return {
        id: c.id, name, initials: initialsOf(name), paid_orders: paid.length, total_spent: money(paid.reduce((x, o) => x + o.total, 0)), marketing_consent: consentOf(c),
        owner: c.ownerId ? { id: c.ownerId, name: owner?.name ?? null } : null, tags: [...c.tags].sort(),
      };
    }),
    total: list.length,
    next_cursor: list.length > input.cursor + input.limit ? input.cursor + input.limit : null,
    filters: { tab: input.tab, q: input.q ?? null },
  };
}

const userName = (id: string | null) => (id ? (DEMO_USERS.find((u) => userUuid(u.id) === id)?.name ?? null) : null);

export function getContact(ctx: AuthContext, rawId: string) {
  const s = state();
  const c = s.contacts.get(parseId(rawId, "Kontak"));
  if (!c) throw new CrmError(404, "NOT_FOUND", "Kontak tidak ditemukan.");
  const name = labelName(ctx, c.name);
  const orders = s.orders.filter((o) => o.contactId === c.id && o.orderedAt <= s.clock).sort((a, b) => b.orderedAt.getTime() - a.orderedAt.getTime());
  const paidOrders = orders.filter((o) => o.paidAt && o.paidAt <= s.clock);
  const owned = ownedMap(s, c.id, s.clock);
  const nameOf = (pid: string) => s.products.find((p) => p.id === pid);
  const deals = [...s.deals.values()].filter((d) => d.contactId === c.id).sort((a, b) => b.openedAt.getTime() - a.openedAt.getTime());
  const extOf = (id: string | null) => (id ? (s.orders.find((o) => o.id === id)?.ext ?? null) : null);
  const tasks = [...s.tasks.values()].filter((t) => t.contactId === c.id).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()).slice(0, 20);
  const tokens = [...s.tokens.values()].filter((t) => t.contactId === c.id).slice(0, 20);
  const marketingLog = c.log.slice().sort((a, b) => b.at.getTime() - a.at.getTime());

  const timeline: { at: string; type: string; text: string }[] = [];
  for (const o of orders.slice(0, 20)) {
    timeline.push({ at: o.orderedAt.toISOString(), type: "order", text: `Order ${o.ext} dibuat` });
    if (o.paidAt && o.paidAt <= s.clock) timeline.push({ at: o.paidAt.toISOString(), type: "paid", text: `Order ${o.ext} lunas` });
  }
  for (const k of marketingLog) timeline.push({ at: k.at.toISOString(), type: "consent", text: `Izin promosi ${k.status === "revoked" ? "dicabut" : "diberikan"} (${k.source})` });
  for (const d of deals) for (const h of d.history) timeline.push({ at: h.at.toISOString(), type: "stage", text: `Tahap peluang ${h.prev ?? "baru"} → ${h.next}${h.reason ? ` (${h.reason})` : ""}` });
  const tokenIds = new Set(tokens.map((t) => t.id));
  for (const v of s.visits.filter((x) => tokenIds.has(x.tokenId)).slice(-30)) {
    const t = s.tokens.get(v.tokenId)!;
    const p = s.pipelines.get(t.pipelineId)!;
    const label = versionOf(p, t.workflowId).def.steps.find((x) => x.step_key === v.stepKey)?.label ?? v.stepKey;
    timeline.push({ at: v.leftAt.toISOString(), type: "flow", text: `${p.name}: ${label} → ${v.result}${v.reason ? ` (${reasonText(v.reason)})` : ""}` });
  }
  for (const t of tasks) timeline.push({ at: t.createdAt.toISOString(), type: "task", text: `Tugas "${t.title}" dibuat` });
  timeline.sort((a, b) => (a.at < b.at ? 1 : -1));

  return {
    contact: { id: c.id, name, initials: initialsOf(name), first_seen: c.firstSeen.toISOString(), owner: c.ownerId ? { id: c.ownerId, name: userName(c.ownerId) } : null, identity_level: name === null ? "hidden" : name === c.name ? "full" : "masked" },
    identities: [{ kind: "provider_id", label: "ID penyedia", verified: false }],
    consent: {
      marketing: consentOf(c),
      transactional: "none" as Consent,
      history: marketingLog.map((k) => ({ id: k.id, purpose: k.purpose, status: k.status, source: k.source, has_proof: k.hasProof, policy_version: "sim-1", recorded_at: k.at.toISOString(), channel: "ID penyedia" })),
    },
    purchases: {
      paid_orders: paidOrders.length,
      total_spent: money(paidOrders.reduce((x, o) => x + o.total, 0)),
      orders: orders.slice(0, 20).map((o) => ({ id: o.id, external_id: o.ext, ordered_at: o.orderedAt.toISOString(), payment_status: o.paidAt && o.paidAt <= s.clock ? "paid" : "unpaid", paid_at: o.paidAt && o.paidAt <= s.clock ? o.paidAt.toISOString() : null, total: money(o.total) })),
    },
    ownership: [...owned.entries()].map(([pid, v]) => ({ product_id: pid, name: nameOf(pid)?.name ?? "", sku: nameOf(pid)?.sku ?? "", via_bundle: v.via ? { id: v.via, name: nameOf(v.via)?.name ?? null } : null, order_external_id: v.order })).sort((a, b) => a.name.localeCompare(b.name)),
    deals: deals.map((d) => ({
      id: d.id, kind: d.kind, kind_label: DEAL_KIND_LABEL[d.kind] ?? d.kind, stage: d.stage, potential: money(d.potential), opened_at: d.openedAt.toISOString(),
      closed_at: d.closedAt?.toISOString() ?? null, loss_reason: d.lossReason, pipeline: d.pipelineId ? (s.pipelines.get(d.pipelineId)?.name ?? null) : null, origin_order: extOf(d.originOrder), result_order: extOf(d.resultOrder),
      result_paid: d.resultOrder ? (s.orders.find((o) => o.id === d.resultOrder)?.paidAt ?? null) !== null : false, target_product: d.targetProduct ? (nameOf(d.targetProduct)?.name ?? null) : null,
      link: d.link ? { state: d.link.state, reason: d.link.reason, reason_text: d.link.reason ? LINK_REASON_TEXT[d.link.reason] : null, candidates: d.link.candidates.map((id) => extOf(id) ?? id).sort() } : null,
      actual_value: d.link?.actualValue != null ? money(d.link.actualValue) : null,
    })),
    tags: [...c.tags].sort(),
    tasks: tasks.map((t) => ({ id: t.id, title: t.title, kind: t.kind, status: t.status, due_at: t.dueAt?.toISOString() ?? null, assignee: t.assigneeId ? { id: t.assigneeId, name: userName(t.assigneeId) } : null, note: t.note })),
    monitoring: tokens.map((t) => {
      const p = s.pipelines.get(t.pipelineId)!;
      const e = explain({ state: t.state.status, outcome: t.state.outcome, wait_kind: t.state.waitKind, recheck_count: t.state.recheckCount }, p.status === "paused");
      const v = versionOf(p, t.workflowId);
      return { token_id: t.id, pipeline: p.name, version: v.version, state: t.state.status, step: v.def.steps.find((x) => x.step_key === t.state.stepKey)?.label ?? t.state.stepKey, step_key: t.state.stepKey, resume_at: t.state.resumeAt?.toISOString() ?? null, reason_code: e.code, reason: e.text };
    }),
    timeline: timeline.slice(0, 60),
  };
}

export function optOutContact(ctx: AuthContext, rawId: string, input: z.output<typeof optOutSchema>) {
  const s = state();
  const c = s.contacts.get(parseId(rawId, "Kontak"));
  if (!c) throw new CrmError(404, "NOT_FOUND", "Kontak tidak ditemukan.");
  const now = s.clock;
  let revoked = 0;
  if (c.consent !== "revoked") {
    c.log.push({ id: detUuid(`consent:${c.id}:${s.seq++}`), purpose: "marketing", status: "revoked", source: "cs_manual", hasProof: true, at: now });
    c.consent = "revoked";
    revoked = 1;
  }
  let cancelled = 0;
  for (const t of s.tokens.values()) {
    if (t.contactId !== c.id || isTerminal(t.state)) continue;
    const p = s.pipelines.get(t.pipelineId)!;
    if (reachableMessages(graphOf(versionOf(p, t.workflowId)), t.state.stepKey).length === 0) continue;
    apply(s, p, t, cancelToken(t.state, "OPT_OUT", now), now);
    cancelled++;
  }
  optOutHook?.(c.id, now);
  const id = detUuid(`task:optout:${c.id}:${s.seq++}`);
  s.tasks.set(id, { id, contactId: c.id, dealId: null, title: "Pesan dihentikan atas permintaan", kind: "optout_note", status: "done", dueAt: null, assigneeId: userUuid(ctx.user.id), note: input.reason, createdAt: now, dedupe: null });
  return { ok: true, marketing_consent: "revoked" as const, identities_revoked: revoked, tokens_cancelled: cancelled };
}

/** Koreksi atau hapus data (A3), versi demo: sama bentuk dengan implementasi PostgreSQL, hanya dalam memori. */
export function dataRequest(ctx: AuthContext, input: ErasureRequest): DataRequestResult {
  const s = state();
  const c = s.contacts.get(parseId(input.contact_id, "Kontak"));
  if (!c) throw new CrmError(404, "NOT_FOUND", "Kontak tidak ditemukan.");
  const now = s.clock;
  const push = (summary: Record<string, number | string>) =>
    s.dataRequests.unshift({ id: detUuid(`dsr:${c.id}:${s.seq++}`), at: now.toISOString(), kind: input.kind, contact_id: c.id, by: userName(userUuid(ctx.user.id)), reason: input.reason.trim(), summary });
  if (input.kind === "correct") {
    if (c.erasedAt) throw new CrmError(409, "ERASED", "Data kontak ini sudah dihapus dan tidak bisa dikoreksi.");
    c.name = input.display_name!;
    const summary = { fields: 1 };
    push(summary);
    return { ok: true, kind: "correct", contact_id: c.id, already: false, summary };
  }
  if (c.erasedAt) return { ok: true, kind: "erase", contact_id: c.id, already: true, summary: {} };
  let revoked = 0;
  if (c.consent !== "revoked") {
    c.log.push({ id: detUuid(`consent:${c.id}:${s.seq++}`), purpose: "marketing", status: "revoked", source: "data_erasure", hasProof: true, at: now });
    c.consent = "revoked";
    revoked = 1;
  }
  let cancelled = 0;
  for (const t of s.tokens.values()) {
    if (t.contactId !== c.id || isTerminal(t.state)) continue;
    const p = s.pipelines.get(t.pipelineId)!;
    if (reachableMessages(graphOf(versionOf(p, t.workflowId)), t.state.stepKey).length === 0) continue;
    apply(s, p, t, cancelToken(t.state, "OPT_OUT", now), now);
    cancelled++;
  }
  optOutHook?.(c.id, now);
  let tasks = 0;
  for (const t of s.tasks.values()) {
    if (t.contactId !== c.id) continue;
    t.note = null;
    if (t.kind !== "optout_note") t.title = "Tugas pelanggan (data dihapus)";
    tasks++;
  }
  for (const d of s.deals.values()) {
    if (d.contactId !== c.id) continue;
    if (d.lossReason) d.lossReason = d.stage === "hilang" ? "data dihapus" : null;
    for (const h of d.history) h.reason = null;
  }
  c.name = ERASED_NAME;
  c.erasedAt = now;
  const summary = { identities: 1, consent_revoked: revoked, tokens_cancelled: cancelled, messages_cancelled: 0, numbers_blocked: 0, tasks_cleaned: tasks, messages_cleaned: 0, payloads_redacted: 0, payloads_pending: 0 };
  push(summary);
  return { ok: true, kind: "erase", contact_id: c.id, already: false, summary };
}

export function listDataRequests(): DataRequestDto[] {
  return state().dataRequests.slice(0, 50);
}

export function importTags(ctx: AuthContext, input: z.output<typeof tagImportSchema>) {
  const s = state();
  const parsed = parseTagCsv(input.csv);
  if (!parsed.ok) throw new CrmError(422, "VALIDATION", parsed.error);
  const result = tagImportResult(parsed.rows, (key) => {
    const c = s.contacts.get(key);
    return c ? { id: c.id, tags: c.tags } : null;
  });
  if (input.apply) for (const a of result.add) s.contacts.get(a.contactId)!.tags.add(a.tag);
  void ctx;
  return { applied: input.apply, ...result.summary };
}

export function setTag(rawId: string, name: string, op: "add" | "remove") {
  const c = state().contacts.get(parseId(rawId, "Kontak"));
  if (!c) throw new CrmError(404, "NOT_FOUND", "Kontak tidak ditemukan.");
  if (op === "add") c.tags.add(name);
  else c.tags.delete(name);
  return { tags: [...c.tags].sort() };
}

// ---- Tugas dan tahap ----

export function listTasks(ctx: AuthContext, input: z.output<typeof taskListSchema>) {
  const s = state();
  const me = userUuid(ctx.user.id);
  const mine = (input.scope ?? (ctx.user.roles.includes("owner") ? "all" : "mine")) === "mine";
  let list = [...s.tasks.values()].filter((t) => t.kind !== "optout_note");
  if (mine) list = list.filter((t) => t.assigneeId === me);
  const now = s.clock;
  if (input.filter === "open") list = list.filter((t) => t.status === "open");
  if (input.filter === "done") list = list.filter((t) => t.status === "done");
  if (input.filter === "unassigned") list = list.filter((t) => t.status === "open" && !t.assigneeId);
  if (input.filter === "late") list = list.filter((t) => t.status === "open" && t.dueAt && t.dueAt < now);
  list.sort((a, b) => (a.dueAt?.getTime() ?? Infinity) - (b.dueAt?.getTime() ?? Infinity) || a.createdAt.getTime() - b.createdAt.getTime());
  const page = list.slice(input.cursor, input.cursor + input.limit);
  return {
    items: page.map((t) => {
      const c = s.contacts.get(t.contactId);
      return {
        id: t.id, title: t.title, kind: t.kind, status: t.status, due_at: t.dueAt?.toISOString() ?? null, late: t.status === "open" && !!t.dueAt && t.dueAt < now, note: t.note,
        assignee: t.assigneeId ? { id: t.assigneeId, name: userName(t.assigneeId) } : null, contact: c ? { id: c.id, name: labelName(ctx, c.name) } : null, deal_stage: t.dealId ? (s.deals.get(t.dealId)?.stage ?? null) : null,
      };
    }),
    total: list.length,
    next_cursor: list.length > input.cursor + input.limit ? input.cursor + input.limit : null,
    as_of: now.toISOString(),
    filters: { filter: input.filter, scope: mine ? "mine" : "all" },
  };
}

function checkAssignee(id: string | null | undefined): void {
  if (id === null || id === undefined) return;
  if (!isUuid(id)) throw new CrmError(422, "VALIDATION", "assignee_id harus berupa ID pengguna.");
  if (!DEMO_USERS.some((u) => userUuid(u.id) === id)) throw new CrmError(422, "ASSIGNEE_NO_ACCESS", "PIC tidak punya akses ke toko ini.");
}

export function patchTask(rawId: string, input: z.output<typeof taskPatchSchema>) {
  const s = state();
  const t = s.tasks.get(parseId(rawId, "Tugas"));
  if (!t) throw new CrmError(404, "NOT_FOUND", "Tugas tidak ditemukan.");
  checkAssignee(input.assignee_id);
  if (input.status !== undefined) t.status = input.status;
  if (input.assignee_id !== undefined) t.assigneeId = input.assignee_id;
  if (input.due_at !== undefined) t.dueAt = input.due_at ? new Date(input.due_at) : null;
  if (input.note !== undefined) t.note = input.note;
  return { id: t.id, status: t.status };
}

export function createTask(ctx: AuthContext, input: z.output<typeof taskCreateSchema>) {
  const s = state();
  const cid = parseId(input.contact_id, "Kontak");
  if (!s.contacts.has(cid)) throw new CrmError(404, "NOT_FOUND", "Kontak tidak ditemukan.");
  checkAssignee(input.assignee_id);
  const id = detUuid(`task:manual:${s.seq++}`);
  s.tasks.set(id, { id, contactId: cid, dealId: null, title: input.title, kind: "follow_up", status: "open", dueAt: input.due_at ? new Date(input.due_at) : null, assigneeId: input.assignee_id ?? null, note: input.note ?? null, createdAt: s.clock, dedupe: null });
  void ctx;
  return { id };
}

export function bulkAssign(input: z.output<typeof bulkSchema>) {
  checkAssignee(input.assignee_id);
  const results = input.ids.map((raw) => {
    try {
      patchTask(raw, { assignee_id: input.assignee_id });
      return { id: raw, ok: true as boolean, error: undefined as string | undefined };
    } catch (e) {
      return { id: raw, ok: false, error: e instanceof CrmError ? e.code : "ERROR" };
    }
  });
  return { changed: results.filter((r) => r.ok).length, requested: input.ids.length, results };
}

export function moveDealStage(ctx: AuthContext, rawId: string, input: z.output<typeof stageSchema>) {
  const s = state();
  const d = s.deals.get(parseId(rawId, "Peluang"));
  if (!d) throw new CrmError(404, "NOT_FOUND", "Peluang tidak ditemukan.");
  if (input.stage === "menang") throw new CrmError(422, "PAYMENT_PROTECTED", "Tahap menang hanya berubah lewat bukti pembayaran, tidak dapat diubah manual.");
  if (!(MANUAL_STAGES as readonly string[]).includes(input.stage)) throw new CrmError(422, "VALIDATION", "Tahap tidak dikenal.");
  if (d.stage !== "menang" && !stageAllowed(d.kind, input.stage)) throw new CrmError(422, "STAGE_NOT_ALLOWED", "Tahap ini tidak berlaku untuk jenis peluang tersebut.");
  if (input.stage === "hilang" && !input.loss_reason) throw new CrmError(422, "VALIDATION", "Isi alasan ditutup.");
  if (d.stage === "menang") throw new CrmError(409, "PAYMENT_PROTECTED", "Peluang sudah menang berdasarkan bukti pembayaran dan tidak dapat dipindahkan.");
  if (d.stage === input.stage) return { stage: d.stage, changed: false };
  d.history.push({ prev: d.stage, next: input.stage, at: s.clock, reason: input.reason, source: "manual" });
  d.stage = input.stage;
  d.closedAt = input.stage === "hilang" || input.stage === "selesai" ? s.clock : null;
  d.lossReason = input.stage === "hilang" ? (input.loss_reason ?? null) : null;
  if (d.kind === "after_sales" && d.closedAt) closeDealWork(d.id, "AFTER_SALES_CLOSED", s.clock);
  void ctx;
  return { stage: d.stage, changed: true };
}

// ---- Jembatan ke pengiriman WooWa (P6) ----
// Menarik pesan yang dihasilkan alur dan menyediakan fakta kontak/order untuk pengendali kirim tiruan. Hanya baca,
// kecuali revokeContact yang meniru pencabutan izin (STOP) beserta pembatalan token alur.

export interface FlowMessageInfo {
  tokenId: string; pipelineId: string; stepKey: string; contactId: string; dealId: string; orderId: string | null;
  purpose: string; templateKey: string; templateVersion: number; offerProductId: string | null; at: Date;
  /** Pesan Peta Produk: sourceRef = baris antrean. Alur biasa memakai tokenId. */
  source?: "peta"; sourceRef?: string; expiresAt?: Date; defer?: boolean;
}
let flowMessages: FlowMessageInfo[] = [];
let optOutHook: ((contactId: string, now: Date) => void) | null = null;
let dealClosedHook: ((dealId: string, code: string, now: Date) => void) | null = null;
export function setDealClosedHook(h: ((dealId: string, code: string, now: Date) => void) | null): void {
  dealClosedHook = h;
}
export const queueDemoMessage = (m: FlowMessageInfo): void => void flowMessages.push(m);

/** Batalkan token alur dan pesan antre milik satu peluang yang ditutup. */
export function closeDealWork(dealId: string, code: string, now: Date): void {
  const s = state();
  for (const t of s.tokens.values()) {
    if (t.dealId !== dealId || isTerminal(t.state)) continue;
    apply(s, s.pipelines.get(t.pipelineId)!, t, cancelToken(t.state, "AFTER_SALES_CLOSED", now), now);
  }
  flowMessages = flowMessages.filter((m) => m.dealId !== dealId);
  dealClosedHook?.(dealId, code, now);
}

/** Pesan tawaran peta sudah diterima transport perekam: peluang menjadi ditawari. */
export function markPetaOffered(dealId: string, at: Date): void {
  const d = state().deals.get(dealId);
  if (!d || d.stage !== "siap_ditawari") return;
  d.history.push({ prev: d.stage, next: "ditawari", at, reason: "Pesan tawaran terkirim (simulasi)", source: "system" });
  d.stage = "ditawari";
}

export function drainFlowMessages(): FlowMessageInfo[] {
  const x = flowMessages;
  flowMessages = [];
  return x;
}
export function setOptOutHook(h: ((contactId: string, now: Date) => void) | null): void {
  optOutHook = h;
}
/** Identitas keadaan CRM demo saat ini; berubah setiap reset. */
export function crmGeneration(): object {
  return state();
}

export function messagingBridge() {
  const s = state();
  const productName = (id: string) => s.products.find((p) => p.id === id)?.name ?? "produk";
  const orderOf = (id: string) => s.orders.find((o) => o.id === id);
  return {
    now: () => s.clock,
    contactIds: (): string[] => [...s.contacts.keys()],
    nameOf: (id: string) => s.contacts.get(id)?.name ?? "",
    consentOf: (id: string): Consent => s.contacts.get(id)?.consent ?? "none",
    productName,
    productIds: (): string[] => s.products.map((p) => p.id),
    orderPaid: (id: string, now: Date): boolean => {
      const o = orderOf(id);
      return !!o?.paidAt && o.paidAt.getTime() <= now.getTime();
    },
    order: (id: string) => {
      const o = orderOf(id);
      return o ? { externalId: o.ext, amount: o.total } : null;
    },
    owns: (contactId: string, productId: string, now: Date): boolean => ownedSet(s, contactId, now).has(productId),
    awaitingReply: (contactId: string): boolean => awaitingReply(s, contactId),
    pipelinePaused: (tokenId: string): boolean => {
      const t = s.tokens.get(tokenId);
      return t ? s.pipelines.get(t.pipelineId)?.status === "paused" : false;
    },
    segment(spec: { bought_product_ids: string[]; target_product_id: string | null; paid_within_days: number | null }, now: Date) {
      const since = spec.paid_within_days ? now.getTime() - spec.paid_within_days * 86_400_000 : -Infinity;
      const buyers = new Set<string>();
      const unpaid = new Set<string>();
      for (const o of s.orders) {
        if (o.orderedAt.getTime() > now.getTime()) continue;
        if (o.paidAt && o.paidAt.getTime() <= now.getTime()) {
          if (o.paidAt.getTime() >= since && (spec.bought_product_ids.length === 0 || spec.bought_product_ids.includes(o.productId))) buyers.add(o.contactId);
        } else unpaid.add(o.contactId);
      }
      const offerOpen = new Set<string>();
      for (const d of s.deals.values()) {
        if (spec.target_product_id && d.targetProduct === spec.target_product_id && !["menang", "hilang"].includes(d.stage)) offerOpen.add(d.contactId);
      }
      return [...buyers].map((id) => {
        const c = s.contacts.get(id)!;
        let irrelevant: string | null = null;
        if (c.tags.has("komplain")) irrelevant = "Ada komplain terbuka";
        else if (unpaid.has(id)) irrelevant = "Ada pembayaran yang menunggu";
        else if (offerOpen.has(id)) irrelevant = "Penawaran produk ini sedang berjalan";
        return { contactId: id, name: c.name, consent: c.consent, ownsTarget: spec.target_product_id ? ownedSet(s, id, now).has(spec.target_product_id) : false, irrelevant };
      });
    },
    /** Cabut izin promosi dan batalkan token alur yang masih bisa mengirim pesan. Mengembalikan jumlah token dibatalkan. */
    revokeContact(contactId: string, source: string, now: Date): number {
      const c = s.contacts.get(contactId);
      if (!c) return 0;
      if (c.consent !== "revoked") {
        c.log.push({ id: detUuid(`consent:${c.id}:${s.seq++}`), purpose: "marketing", status: "revoked", source, hasProof: true, at: now });
        c.consent = "revoked";
      }
      let cancelled = 0;
      for (const t of s.tokens.values()) {
        if (t.contactId !== c.id || isTerminal(t.state)) continue;
        const p = s.pipelines.get(t.pipelineId)!;
        if (reachableMessages(graphOf(versionOf(p, t.workflowId)), t.state.stepKey).length === 0) continue;
        apply(s, p, t, cancelToken(t.state, "OPT_OUT", now), now);
        cancelled++;
      }
      return cancelled;
    },
  };
}

// ---- Kontrol jam demo ----

/** Demo U07: kontak membeli produk tujuan sebuah penawaran (order lunas pada jam virtual). count > 1 menghasilkan kandidat ganda (ambigu). */
export function simulateOfferOrders(rawDealId: string, count: number): string[] {
  const s = state();
  const d = s.deals.get(parseId(rawDealId, "Peluang"));
  if (!d) throw new CrmError(404, "NOT_FOUND", "Peluang tidak ditemukan.");
  if (d.kind === "acquisition" || !d.targetProduct) throw new CrmError(422, "NOT_AN_OFFER", "Peluang ini bukan penawaran lanjutan.");
  const price = s.products.find((p) => p.id === d.targetProduct)?.price ?? 0;
  const made: string[] = [];
  for (let i = 0; i < count; i++) {
    const n = ++s.seq;
    const ext = `SIM-TUJUAN-${n}`;
    s.orders.push({ id: detUuid(`order:sim-offer:${n}`), ext, contactId: d.contactId, productId: d.targetProduct, orderedAt: s.clock, paidAt: s.clock, total: price });
    made.push(ext);
  }
  return made;
}

export function demoControl(input: { action: "tick" | "advance" | "set_clock" | "reset_clock"; minutes?: number; at?: string }) {
  if (input.action === "reset_clock") {
    resetDemoCrm();
    idemSeen = new Map();
    const s = state();
    return { clock: s.clock.toISOString(), virtual: false, stats: { started: 0, processed: 0, dealsWon: 0, offersLinked: 0, offersAmbiguous: 0 } };
  }
  const s = state();
  if (input.action === "advance") s.clock = new Date(s.clock.getTime() + (input.minutes ?? 0) * MIN);
  if (input.action === "set_clock" && input.at) s.clock = new Date(input.at);
  const r = demoTick(s.clock);
  return { clock: s.clock.toISOString(), virtual: true, stats: { started: r.started, processed: r.processed, dealsWon: 0, offersLinked: r.offersLinked, offersAmbiguous: r.offersAmbiguous } };
}

export { SIM_STORE, definitionSchema };
