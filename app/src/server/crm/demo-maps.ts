// Peta Produk dan after-sales untuk APP_MODE=demo (in-memory). Aturan sama dengan product-map.ts: perencana dan
// pemeriksaan yang dipakai adalah modul murni domain/product-map. Tema dan kartu contoh berlabel "(contoh)".

import { randomUUID } from "node:crypto";
import type { z } from "zod";
import type { MetricDeal } from "@/domain/product-map/metrics";
import { planContact, type PlanAction, type PlanCard, type PlanEntry, type PlanOffer } from "@/domain/product-map/plan";
import { CLOSE_REASON, type Rung } from "@/domain/product-map/types";
import { validateRungs } from "@/domain/product-map/validate";
import type { AuthContext } from "@/server/auth";
import { CrmError, isUuid, parseId } from "./common";
import { closeDealWork, demoState, detUuid, ownedSet, queueDemoMessage, userUuid, type DDeal, type DOrder, type State } from "./demo";
import { simulate } from "./product-map";
import {
  assertCanRename, buildList, rungsFromInput, wibRange,
  type activateMapSchema, type DraftInput, type rangeSchema, type simulateMapSchema, type ThemeData, type themeSchema,
} from "./product-map-shared";

interface DQueue {
  id: string;
  contactId: string;
  cardId: string;
  rungId: string;
  state: "queued" | "offered" | "skipped" | "cancelled";
  reason: string | null;
  dueAt: Date;
  offerDealId: string | null;
  expiresAt: Date | null;
}

export interface DMaps {
  themes: ThemeData[];
  queue: DQueue[];
  replies: { id: string; contactId: string; at: Date }[];
}

const HOUR = 3_600_000;
export const REPLY_DUE_MS = 2 * HOUR;

export const emptyMaps = (): DMaps => ({ themes: [], queue: [], replies: [] });

const isOpenOffer = (d: DDeal) => (d.kind === "upsell" || d.kind === "cross_sell") && d.stage !== "menang" && d.stage !== "hilang";

export function awaitingReply(s: State, contactId: string): boolean {
  for (const t of s.tasks.values()) if (t.contactId === contactId && t.kind === "reply" && t.status === "open") return true;
  return false;
}

const rungById = (s: State, id: string): Rung | undefined => {
  for (const t of s.maps.themes) for (const v of t.versions) for (const r of v.rungs) if (r.id === id) return r;
  return undefined;
};

/** Produk order asal termasuk komponen bundel. */
function sourcesOf(s: State, order: DOrder | undefined): Set<string> {
  const out = new Set<string>();
  const stack = order ? [order.productId] : [];
  while (stack.length) {
    const p = stack.pop()!;
    if (out.has(p)) continue;
    out.add(p);
    stack.push(...(s.bundles.get(p) ?? []));
  }
  return out;
}

function move(d: DDeal, next: string, now: Date, reason: string, source = "system"): void {
  d.history.push({ prev: d.stage, next, at: now, reason, source });
  d.stage = next;
  if (next === "hilang" || next === "selesai" || next === "menang") {
    d.closedAt = now;
    if (next === "hilang") d.lossReason = reason;
  }
}

export function ensureAfterSalesDeal(s: State, order: DOrder, pipelineId: string, now: Date): DDeal {
  const id = detUuid(`deal:aftersales:${pipelineId}:${order.id}`);
  let d = s.deals.get(id);
  if (!d) {
    const at = order.paidAt ?? now;
    d = {
      id, contactId: order.contactId, kind: "after_sales", stage: "akses_aktif", potential: 0, openedAt: at, closedAt: null, lossReason: null, pipelineId, originOrder: order.id,
      resultOrder: null, targetProduct: null, ownerId: s.contacts.get(order.contactId)?.ownerId ?? null, history: [{ prev: null, next: "akses_aktif", at, reason: "Akses produk aktif", source: "event" }],
    };
    s.deals.set(id, d);
  }
  return d;
}

function createOffer(s: State, contactId: string, a: Extract<PlanAction, { type: "offer" }>, now: Date): void {
  const card = s.deals.get(a.cardId)!;
  const q = s.maps.queue.find((x) => x.cardId === a.cardId && x.rungId === a.rungId)!;
  const origin = card.originOrder!;
  if ([...s.deals.values()].some((d) => d.originOrder === origin && d.targetProduct === a.rung.target && d.kind === a.rung.kind)) {
    q.state = "skipped";
    q.reason = CLOSE_REASON.duplicate;
    return;
  }
  const product = s.products.find((p) => p.id === a.rung.target)!;
  const id = detUuid(`deal:peta:${q.id}`);
  s.deals.set(id, {
    id, contactId, kind: a.rung.kind, stage: "siap_ditawari", potential: product.price, openedAt: now, closedAt: null, lossReason: null, pipelineId: card.pipelineId, originOrder: origin,
    resultOrder: null, targetProduct: a.rung.target, sourceProduct: a.rung.source, ownerId: card.ownerId, history: [{ prev: null, next: "siap_ditawari", at: now, reason: "Tawaran dari Peta Produk", source: "system" }],
  });
  Object.assign(q, { state: "offered", offerDealId: id, expiresAt: a.expiresAt, reason: null });
  if (a.rung.templateKey) {
    queueDemoMessage({
      source: "peta", sourceRef: q.id, tokenId: q.id, pipelineId: card.pipelineId ?? "", stepKey: "peta", contactId, dealId: id, orderId: origin, purpose: a.rung.kind,
      templateKey: a.rung.templateKey, templateVersion: a.rung.templateVersion ?? 1, offerProductId: a.rung.target, at: now, expiresAt: a.expiresAt, defer: true,
    });
  } else {
    const tid = detUuid(`task:peta:${q.id}`);
    s.tasks.set(tid, { id: tid, contactId, dealId: id, title: `Tawarkan ${product.name}`, kind: "follow_up", status: "open", dueAt: new Date(now.getTime() + 24 * HOUR), assigneeId: card.ownerId, note: null, createdAt: now, dedupe: `peta:${q.id}` });
  }
}

/** Jalankan perencana untuk setiap kontak yang punya kartu, antrean atau tawaran peta terbuka (idempoten). */
export function demoPlan(s: State, now: Date): void {
  const contacts = new Set<string>();
  for (const d of s.deals.values()) if (d.kind === "after_sales" && !d.closedAt) contacts.add(d.contactId);
  for (const q of s.maps.queue) if (q.state === "queued" || (q.offerDealId && isOpenOffer(s.deals.get(q.offerDealId)!))) contacts.add(q.contactId);
  for (const contactId of contacts) {
    const mine = [...s.deals.values()].filter((d) => d.contactId === contactId);
    const queue = s.maps.queue.filter((q) => q.contactId === contactId);
    const archived = new Set(s.maps.themes.filter((t) => t.status === "archived").flatMap((t) => t.versions.flatMap((v) => v.rungs.map((r) => r.id))));
    const cards = mine.filter((d) => d.kind === "after_sales" && !d.closedAt).sort((a, b) => a.openedAt.getTime() - b.openedAt.getTime()).map((d): PlanCard => ({
      id: d.id,
      stage: d.stage,
      openedAt: d.openedAt,
      kandidatAt: [...d.history].reverse().find((h) => h.next === "kandidat")?.at ?? null,
      passedTestimonial: d.history.some((h) => h.next === "minta_testimoni"),
      originRefunded: false, // demo.json tidak memuat refund
      sources: sourcesOf(s, s.orders.find((o) => o.id === d.originOrder)),
      queueCount: queue.filter((q) => q.cardId === d.id).length,
    }));
    const offers = mine.filter((d) => (d.kind === "upsell" || d.kind === "cross_sell") && d.targetProduct).map((d): PlanOffer => ({
      id: d.id,
      open: isOpenOffer(d),
      stage: d.stage,
      target: d.targetProduct!,
      originRefunded: false,
      expiresAt: queue.find((q) => q.offerDealId === d.id)?.expiresAt ?? null,
      ambiguous: d.link?.state === "ambiguous",
      refusedAt: d.history.find((h) => h.next === "hilang" && h.source === "manual")?.at ?? null,
    }));
    const actions = planContact({
      now,
      consent: s.contacts.get(contactId)!.consent,
      awaitingReply: awaitingReply(s, contactId),
      owned: ownedSet(s, contactId, now),
      refundedProducts: new Set(),
      cards,
      queue: queue.filter((q) => q.state === "queued" && !archived.has(q.rungId)).map((q): PlanEntry => ({ cardId: q.cardId, rung: rungById(s, q.rungId)!, dueAt: q.dueAt })),
      offers,
      themes: s.maps.themes,
    });
    for (const a of actions) {
      switch (a.type) {
        case "cancel_queue":
          for (const q of s.maps.queue) if (q.cardId === a.cardId && q.state === "queued") Object.assign(q, { state: "cancelled", reason: a.reason });
          break;
        case "close_card": {
          const d = s.deals.get(a.cardId)!;
          move(d, a.stage, now, a.reason);
          if (a.stage === "hilang") closeDealWork(d.id, "AFTER_SALES_CLOSED", now);
          break;
        }
        case "close_offer":
          move(s.deals.get(a.dealId)!, "hilang", now, a.reason);
          closeDealWork(a.dealId, "OFFER_CLOSED", now);
          break;
        case "enqueue":
          s.maps.queue.push({ id: detUuid(`queue:${a.cardId}:${a.rungId}`), contactId, cardId: a.cardId, rungId: a.rungId, state: "queued", reason: null, dueAt: a.dueAt, offerDealId: null, expiresAt: null });
          break;
        case "skip": {
          const q = s.maps.queue.find((x) => x.cardId === a.cardId && x.rungId === a.rungId && x.state === "queued");
          if (q) Object.assign(q, { state: "skipped", reason: a.reason });
          break;
        }
        case "offer":
          createOffer(s, contactId, a, now);
          break;
      }
    }
  }
}

/** Balasan WA (adaptor simulasi): tugas "Balas pelanggan", satu yang terbuka per kontak. */
export function recordReply(rawContactId: string): { recorded: boolean; task: boolean } {
  const s = demoState();
  const c = s.contacts.get(parseId(rawContactId, "Kontak"));
  if (!c) throw new CrmError(404, "NOT_FOUND", "Kontak tidak ditemukan.");
  const id = detUuid(`reply:${c.id}:${s.seq++}`);
  s.maps.replies.push({ id, contactId: c.id, at: s.clock });
  if (awaitingReply(s, c.id)) return { recorded: true, task: false };
  const deal = [...s.deals.values()].filter((d) => d.contactId === c.id && d.kind !== "acquisition" && !d.closedAt).sort((a, b) => b.openedAt.getTime() - a.openedAt.getTime())[0];
  const tid = detUuid(`task:${id}`);
  s.tasks.set(tid, { id: tid, contactId: c.id, dealId: deal?.id ?? null, title: "Balas pelanggan", kind: "reply", status: "open", dueAt: new Date(s.clock.getTime() + REPLY_DUE_MS), assigneeId: c.ownerId ?? userUuid("demo-cs"), note: null, createdAt: s.clock, dedupe: `reply:${id}` });
  return { recorded: true, task: true };
}

// ---- API ----

const productsOf = (s: State) => s.products.map((p) => ({ id: p.id, name: p.name, active: true }));

function metricsOf(s: State): { deals: MetricDeal[]; owners: Map<string, number>; queued: { source: string; target: string; kind: string }[] } {
  const deals: MetricDeal[] = [];
  for (const d of s.deals.values()) {
    if ((d.kind !== "upsell" && d.kind !== "cross_sell") || !d.targetProduct || !d.sourceProduct) continue;
    deals.push({
      id: d.id, source: d.sourceProduct, target: d.targetProduct, kind: d.kind,
      offeredAt: d.history.find((h) => h.next === "ditawari" || h.next === "berminat")?.at ?? null,
      interestedAt: d.history.find((h) => h.next === "berminat")?.at ?? null,
      won: d.stage === "menang", value: d.link?.actualValue ?? 0,
    });
  }
  const owners = new Map<string, number>();
  for (const c of s.contacts.keys()) for (const p of ownedSet(s, c, s.clock)) owners.set(p, (owners.get(p) ?? 0) + 1);
  const queued = s.maps.queue.filter((q) => q.state === "queued").map((q) => rungById(s, q.rungId)).filter((r): r is Rung => !!r);
  return { deals, owners, queued };
}

export function listMaps(ctx: AuthContext, range: z.output<typeof rangeSchema>) {
  const s = demoState();
  const { from, to, fromDay, toDay } = wibRange(range, s.clock);
  return buildList(ctx, {
    themes: s.maps.themes.filter((t) => t.status !== "archived"),
    products: productsOf(s).sort((a, b) => a.name.localeCompare(b.name)),
    metrics: { ...metricsOf(s), from, to },
    range: { fromDay, toDay },
    demo: true,
  });
}

function themeOf(s: State, rawId: string): ThemeData {
  const t = s.maps.themes.find((x) => x.id === parseId(rawId, "Tema"));
  if (!t) throw new CrmError(404, "NOT_FOUND", "Tema tidak ditemukan.");
  if (t.status === "archived") throw new CrmError(409, "ARCHIVED", "Tema sudah diarsipkan.");
  return t;
}

export function createTheme(input: z.output<typeof themeSchema>) {
  const s = demoState();
  if (s.maps.themes.some((t) => t.status !== "archived" && t.name === input.name)) throw new CrmError(409, "CONFLICT", "Nama tema sudah dipakai.");
  const id = randomUUID();
  s.maps.themes.push({ id, name: input.name, description: input.description, status: "draft", versions: [{ id: randomUUID(), version: 1, status: "draft", revision: 1, note: null, publishedAt: null, rungs: [] }] });
  return { id };
}

export function saveMapDraft(ctx: AuthContext, rawId: string, input: DraftInput) {
  const s = demoState();
  const theme = themeOf(s, rawId);
  assertCanRename(ctx, theme, input);
  let draft = theme.versions.find((v) => v.status === "draft");
  if ((draft?.revision ?? 0) !== input.revision) throw new CrmError(409, "REVISION_CONFLICT", "Draf sudah diubah di tempat lain. Muat versi terbaru.", { current_revision: draft?.revision ?? 0 });
  const born = new Map(theme.versions.flatMap((v) => v.rungs.map((r) => [r.key, r.createdAt] as const)));
  const products = new Set(s.products.map((p) => p.id));
  const version = draft?.version ?? Math.max(0, ...theme.versions.map((v) => v.version)) + 1;
  const rungs = rungsFromInput(input.rungs, () => randomUUID(), () => s.clock).map((r, i) => {
    if (!products.has(r.source) || !products.has(r.target)) throw new CrmError(422, "PRODUCT_MISSING", "Produk yang dipilih tidak ada di toko ini.");
    if (r.source === r.target) throw new CrmError(422, "SAME_PRODUCT", "Produk asal dan tujuan harus berbeda.");
    return { ...r, id: detUuid(`rung:${theme.id}:${version}:${r.key}`), createdAt: born.get(r.key) ?? new Date(s.clock.getTime() + i) };
  });
  if (!draft) {
    draft = { id: randomUUID(), version, status: "draft", revision: 1, note: null, publishedAt: null, rungs };
    theme.versions.push(draft);
  } else {
    draft.revision += 1;
    draft.rungs = rungs;
  }
  theme.name = input.name;
  theme.description = input.description;
  return { version: draft.version, revision: draft.revision, issues: validateRungs(rungs, (id) => s.products.find((p) => p.id === id)?.name ?? null) };
}

export function activateMap(rawId: string, input: z.output<typeof activateMapSchema>) {
  const s = demoState();
  const theme = themeOf(s, rawId);
  const draft = theme.versions.find((v) => v.status === "draft");
  if (!draft) throw new CrmError(409, "NO_DRAFT", "Tidak ada draf untuk diaktifkan.");
  if (draft.revision !== input.revision) throw new CrmError(409, "REVISION_CONFLICT", "Draf berubah setelah Anda meninjaunya. Tinjau ulang.", { current_revision: draft.revision });
  const issues = validateRungs(draft.rungs, (id) => s.products.find((p) => p.id === id)?.name ?? null);
  if (issues.length) throw new CrmError(422, "VALIDATION_FAILED", "Aktivasi ditolak. Perbaiki anak tangga yang ditandai.", { issues });
  for (const v of theme.versions) if (v.status === "active") v.status = "superseded";
  Object.assign(draft, { status: "active", publishedAt: s.clock, note: input.reason });
  theme.status = "active";
  return { version: draft.version };
}

export function archiveMap(rawId: string) {
  const s = demoState();
  const theme = themeOf(s, rawId);
  theme.status = "archived";
  const ids = new Set(theme.versions.flatMap((v) => v.rungs.map((r) => r.id)));
  for (const q of s.maps.queue) if (q.state === "queued" && ids.has(q.rungId)) Object.assign(q, { state: "cancelled", reason: "Tema diarsipkan" });
  return { status: "archived" as const };
}

export function simulateMap(input: z.output<typeof simulateMapSchema>) {
  const s = demoState();
  if (!isUuid(input.source)) throw new CrmError(422, "VALIDATION", "pilih produk asal");
  return simulate(productsOf(s), input, s.clock);
}

// ---- Data contoh ----

/** Tema dan kartu contoh. Produk berlabel "(contoh)" hanya ada di CRM demo. */
export function seedMaps(s: State): void {
  const published = new Date("2026-12-01T08:00:00+07:00");
  const [quran, fiqih, , istri, umroh, jurnal] = s.products;
  const extra = (key: string, name: string, price: number) => {
    const p = { id: detUuid(`product:${key}`), name, sku: `SIM-CONTOH-${key}`, price };
    s.products.push(p);
    return p;
  };
  const jodoh = extra("jodoh", "Kelas Jodoh (contoh)", 199_000);
  const keluarga = extra("keluarga", "Kelas Keluarga (contoh)", 249_000);
  const haid = extra("haid", "Kelas Haid (contoh)", 99_000);
  extra("webinar", "Webinar Pranikah (contoh)", 49_000);

  const theme = (key: string, name: string, description: string, edges: [typeof jodoh, typeof jodoh, "upsell" | "cross_sell", number, number, number][]) => {
    const id = detUuid(`theme:${key}`);
    const rungs: Rung[] = edges.map(([source, target, kind, delayHours, validHours, priority], i) => ({
      id: detUuid(`rung:${key}:${i}`), key: detUuid(`rungkey:${key}:${i}`), source: source.id, target: target.id, kind, delayHours, validHours, priority,
      templateKey: kind === "upsell" ? "tawaran_upsell" : "tawaran_cross_sell", templateVersion: 1, active: true, createdAt: new Date(published.getTime() + i),
    }));
    s.maps.themes.push({ id, name, description, status: "active", versions: [{ id: detUuid(`version:${key}:1`), version: 1, status: "active", revision: 1, note: "Contoh", publishedAt: published, rungs }] });
  };
  theme("nikah", "Pernikahan (contoh)", "Jodoh sampai keluarga", [
    [quran!, jodoh, "upsell", 72, 72, 1],
    [quran!, jurnal!, "cross_sell", 72, 48, 2],
    [jodoh, istri!, "upsell", 72, 72, 1],
    [istri!, keluarga, "upsell", 168, 72, 1],
  ]);
  theme("fikih", "Fikih (contoh)", "Thaharah dan ibadah", [
    [haid, fiqih!, "upsell", 72, 72, 1],
    [fiqih!, umroh!, "cross_sell", 72, 72, 1],
  ]);

  // Kartu after-sales contoh: pembeli lunas yang berizin, satu per tahap, sisanya kandidat.
  const seen = new Set<string>();
  const buyers = s.orders.filter((o) => {
    if (!o.paidAt || o.paidAt.getTime() > s.clock.getTime() - 5 * 24 * HOUR || o.productId !== quran!.id) return false;
    if (seen.has(o.contactId) || s.contacts.get(o.contactId)!.consent !== "granted" || ownedSet(s, o.contactId, s.clock).has(jurnal!.id)) return false;
    seen.add(o.contactId);
    return true;
  });
  const stages = ["akses_aktif", "onboarding", "follow_up", "minta_testimoni", "kandidat", "kandidat", "kandidat", "kandidat"];
  const pipelineId = detUuid("pipeline:aftersales_ebook");
  buyers.slice(0, stages.length).forEach((o, i) => {
    const card = ensureAfterSalesDeal(s, o, pipelineId, o.paidAt!);
    const path = ["onboarding", "follow_up", "minta_testimoni", "kandidat"];
    for (const [k, stage] of path.slice(0, path.indexOf(stages[i]!) + 1).entries()) move(card, stage, new Date(o.paidAt!.getTime() + (k + 1) * HOUR), "Contoh perjalanan after-sales", "flow");
  });
}

/** Angka contoh: tawaran yang dibuat perencana saat seed dianggap sudah disampaikan; sebagian berminat dan menang. */
export function seedOfferProgress(s: State): void {
  const offers = s.maps.queue.filter((q) => q.offerDealId).map((q) => s.deals.get(q.offerDealId!)!).filter((d) => d.stage === "siap_ditawari");
  offers.forEach((d, i) => {
    d.openedAt = new Date(s.clock.getTime() - 20 * HOUR);
    d.history[0]!.at = d.openedAt;
    move(d, "ditawari", new Date(d.openedAt.getTime() + HOUR), "Contoh: pesan tawaran terkirim");
    if (i === 1 || i === 2) move(d, "berminat", new Date(d.openedAt.getTime() + 2 * HOUR), "Contoh: pelanggan bertanya");
    if (i === 2) {
      const id = detUuid(`order:contoh:${d.id}`);
      const paidAt = new Date(d.openedAt.getTime() + 3 * HOUR);
      s.orders.push({ id, ext: `SIM-CONTOH-${d.id.slice(0, 6)}`, contactId: d.contactId, productId: d.targetProduct!, orderedAt: paidAt, paidAt, total: d.potential });
      move(d, "menang", paidAt, "Order hasil penawaran terverifikasi", "event");
      d.resultOrder = id;
      d.link = { state: "linked", reason: null, candidates: [], actualValue: d.potential };
      // Antrean lanjutan pemenang contoh ditutup: tawaran susulan akan menambah peluang dan pesan pada data demo lain.
      const card = s.maps.queue.find((q) => q.offerDealId === d.id)!.cardId;
      for (const q of s.maps.queue) if (q.cardId === card && q.state === "queued") Object.assign(q, { state: "cancelled", reason: CLOSE_REASON.queueDone });
    }
  });
}
