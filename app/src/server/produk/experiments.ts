import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { parseAdId } from "@/domain/ads";
import { dayToDate, isIsoDate, money } from "@/domain/metrics";
import {
  DEFAULT_MIN_EVIDENCE,
  checkExperimentFields,
  fundsOf,
  isOpen,
  measureExperiment,
  planExperimentAction,
  planExperimentEdit,
  possibleActions,
  productApiId,
  parseProductId,
  stageOf,
  type ExperimentEdit,
  type ExperimentInput,
  type ExperimentRecord,
  type ExperimentMeasure,
} from "@/domain/produk";
import type { DataState, Metric, Money } from "@/types/api";
import {
  EXPERIMENT_STATUS_VALUES,
  type ExperimentAction,
  type ExperimentDetailResponse,
  type ExperimentFunds,
  type ExperimentListResponse,
  type ExperimentMaterial,
  type ExperimentResults,
  type ExperimentStatus,
  type ExperimentSummary,
} from "@/types/produk";
import { ctxCan, errorJson, json, type AuthContext } from "../auth";
import { buildEnvelope } from "../dataset";
import { parseBody, queryObject, unprocessable } from "../params";
import { loadProduk, metaReason, nameMap, ownerNames, type ProdukContext } from "./context";
import type { Saved } from "./store";

const HIDDEN: Metric<Money> = { value: null, state: "unavailable", reason: "FORBIDDEN_FIELD" };
const FILTERS = { from: "2026-12-01", to: "2026-12-15" } as const;

const visibleExp = (p: ProdukContext, e: ExperimentRecord) => p.visible.has(e.productIndex);

function adIndexes(p: ProdukContext, e: ExperimentRecord): number[] {
  return e.materials.map((m) => (m.adRef ? parseAdId(m.adRef) : null)).filter((i): i is number => i !== null && p.ds.adById.has(i));
}

function measure(p: ProdukContext, e: ExperimentRecord): ExperimentMeasure {
  return measureExperiment({ exp: e, adIndexes: adIndexes(p, e), orders: p.ds.orders, insights: p.ds.insights, today: p.today });
}

function fundsFor(p: ProdukContext): ExperimentFunds | null {
  if (!ctxCan(p.ctx, "ads.read")) return null;
  const f = fundsOf(p.budget, p.experiments);
  return { budget: money(f.budget), reserved: money(f.reserved), available: money(f.available), source: p.budgetSource };
}

function summary(p: ProdukContext, e: ExperimentRecord, names: Map<string, string>): ExperimentSummary {
  const canSpend = ctxCan(p.ctx, "ads.read");
  const linked = adIndexes(p, e).length > 0;
  const m = measure(p, e);
  const spent: Metric<Money> = !canSpend
    ? HIDDEN
    : !linked || !m.window
      ? { value: null, state: "unavailable", reason: e.status === "draft" ? "NOT_STARTED" : "NO_AD_LINKED" }
      : { value: money(m.spend), state: p.metaHeld ? "stale" : "complete", ...(p.metaHeld ? { reason: metaReason(p) } : {}) };
  return {
    id: e.code,
    title: e.title,
    product_id: productApiId(e.productIndex),
    product_name: p.ds.productById.get(e.productIndex)?.name ?? "Produk",
    kind: e.kind,
    status: e.status,
    starts_on: e.startsOn,
    ends_on: e.endsOn,
    spend_cap: money(e.spendCap),
    spent,
    verdict: e.verdict,
    owner: nameMap(names, e.ownerId),
    review_on: e.reviewOn,
    revision: e.revision,
  };
}

export async function getExperiments(ctx: AuthContext, url: URL): Promise<Response> {
  const q = queryObject(url.searchParams);
  const status = q.status === undefined ? null : z.enum(EXPERIMENT_STATUS_VALUES).safeParse(q.status);
  if (status && !status.success) return unprocessable("status tidak dikenal.");
  const product = q.product === undefined ? null : parseProductId(q.product);
  if (q.product !== undefined && product === null) return unprocessable("product harus berformat product-0.");
  const p = await loadProduk(ctx);
  const names = await ownerNames(p);
  const mine = p.experiments.filter((e) => visibleExp(p, e));
  const counts = { all: mine.length, draft: 0, running: 0, paused: 0, concluded: 0, cancelled: 0 } as ExperimentListResponse["counts"];
  for (const e of mine) counts[e.status]++;
  const rows = mine.filter((e) => (!status || e.status === status.data) && (product === null || e.productIndex === product)).map((e) => summary(p, e, names));
  const funds = fundsFor(p);
  const body: ExperimentListResponse = {
    ...buildEnvelope(ctx, p.ds, p.st, FILTERS),
    rows,
    counts,
    funds: funds ? { ...funds } : null,
    can_create: ctxCan(ctx, "experiments.write"),
  };
  return json(body);
}

function results(p: ProdukContext, e: ExperimentRecord): ExperimentResults {
  const canSpend = ctxCan(p.ctx, "ads.read");
  const m = measure(p, e);
  const linked = adIndexes(p, e).length > 0;
  const evidence = { min_orders: e.minEvidence.min_orders, min_days: e.minEvidence.min_days, days: m.days, orders: canSpend ? m.orders : null, met: canSpend && m.evidenceMet };
  const capacity = e.capacity ? { limit: e.capacity, used: canSpend ? m.capacityUsed : null, full: canSpend && m.capacityUsed >= e.capacity } : null;
  if (!canSpend) {
    return { state: "unavailable", reason: "FORBIDDEN_FIELD", window: null, days_observed: 0, spend: HIDDEN, paid_orders: null, revenue: HIDDEN, cpa: HIDDEN, roas: null, loss: HIDDEN, loss_limit_reached: false, evidence, capacity };
  }
  const none = (reason: string): ExperimentResults => ({
    state: "unavailable",
    reason,
    window: null,
    days_observed: 0,
    spend: { value: null, state: "unavailable", reason },
    paid_orders: null,
    revenue: { value: null, state: "unavailable", reason },
    cpa: { value: null, state: "unavailable", reason },
    roas: null,
    loss: { value: null, state: "unavailable", reason },
    loss_limit_reached: false,
    evidence,
    capacity,
  });
  if (e.status === "draft") return none("NOT_STARTED");
  if (!linked) return none("NO_AD_LINKED");
  if (!m.window) return none("NO_DATA_IN_WINDOW");
  const state: DataState = p.metaHeld ? "stale" : "complete";
  const reason = p.metaHeld ? metaReason(p) : undefined;
  const mk = (v: number | null): Metric<Money> => (v === null ? { value: null, state: "unavailable", reason: "NO_ORDERS" } : { value: money(v), state, ...(reason ? { reason } : {}) });
  return {
    state,
    ...(reason ? { reason } : {}),
    window: { from: dayToDate(m.window.from), to: dayToDate(m.window.to) },
    days_observed: m.days,
    spend: mk(m.spend),
    paid_orders: m.orders,
    revenue: mk(m.revenue),
    // Nol order lunas: CPA tidak terdefinisi (null), bukan Rp0.
    cpa: mk(m.orders > 0 ? m.spend / m.orders : null),
    roas: m.spend > 0 ? m.revenue / m.spend : null,
    loss: mk(m.loss),
    loss_limit_reached: m.lossReached,
    evidence,
    capacity,
  };
}

function materials(p: ProdukContext, e: ExperimentRecord): ExperimentMaterial[] {
  const canSpend = ctxCan(p.ctx, "ads.read");
  return e.materials.map((m) => {
    const idx = m.adRef ? parseAdId(m.adRef) : null;
    const ad = idx !== null ? p.ds.adById.get(idx) : undefined;
    let spend: Metric<Money> = HIDDEN;
    let paid: number | null = null;
    if (canSpend) {
      if (!ad || idx === null) spend = { value: null, state: "unavailable", reason: "NO_AD_LINKED" };
      else {
        const one = measureExperiment({ exp: e, adIndexes: [idx], orders: p.ds.orders, insights: p.ds.insights, today: p.today });
        spend = one.window ? { value: money(one.spend), state: p.metaHeld ? "stale" : "complete" } : { value: null, state: "unavailable", reason: "NOT_STARTED" };
        paid = one.window ? one.orders : null;
      }
    }
    return { id: m.id, arm: m.arm, label: m.label, ad_id: canSpend ? m.adRef : null, ad_name: canSpend && ad ? ad.name : null, note: m.note, spend, paid_orders: paid };
  });
}

/** Pesan FUNDS memuat sisa dana tes seluruh toko: hanya untuk akun yang boleh melihat data iklan. */
const planMessage = (ctx: AuthContext, r: { code: string; message: string }) =>
  r.code === "FUNDS" && !ctxCan(ctx, "ads.read") ? "Dana tes tidak cukup untuk eksperimen ini." : r.message;

/** Alasan tindakan yang normalnya tersedia sedang ditahan. Kunci: nama tindakan, atau conclude_pass. */
function heldFor(p: ProdukContext, e: ExperimentRecord, meas: ExperimentMeasure): Record<string, string> {
  const held: Record<string, string> = {};
  const meta = p.metas.find((m) => m.index === e.productIndex);
  const others = p.experiments.filter((x) => x.code !== e.code && isOpen(x.status));
  const base = { today: p.today, stage: stageOf(meta?.salesStatus ?? "inactive", meta?.readiness ?? "draft"), readiness: meta?.readiness ?? "draft", budget: p.budget, reservedByOthers: others.reduce((s, x) => s + x.spendCap, 0), metaStale: p.metaHeld, evidenceMet: ctxCan(p.ctx, "ads.read") && meas.evidenceMet, actor: "", decisionId: "" } as const;
  for (const a of possibleActions(e.status)) {
    if (a === "conclude" || a === "cancel") continue;
    const r = planExperimentAction(e, { ...base, action: a }, p.now);
    if (!r.ok) held[a] = planMessage(p.ctx, r);
  }
  if (e.status === "draft") {
    const mine = new Set(e.materials.map((m) => m.adRef).filter((x): x is string => !!x));
    const clash = others.find((x) => x.materials.some((m) => m.adRef && mine.has(m.adRef)));
    if (clash && !held.start) held.start = `Iklan materi sudah dipakai ${clash.code}. Satu iklan hanya boleh diuji satu eksperimen terbuka.`;
  }
  if (isOpen(e.status)) {
    if (p.metaHeld) held.conclude_pass = "Data Meta tertunda. Kesimpulan lolos ditahan sampai sinkronisasi selesai.";
    else if (!base.evidenceMet) held.conclude_pass = "Bukti minimum belum terpenuhi. Pilih Bukti kurang atau tunggu data bertambah.";
  }
  return held;
}

async function detail(p: ProdukContext, e: ExperimentRecord): Promise<ExperimentDetailResponse> {
  const { ctx } = p;
  const names = await ownerNames(p);
  const meta = p.metas.find((m) => m.index === e.productIndex);
  const meas = measure(p, e);
  const canWrite = ctxCan(ctx, "experiments.write");
  const funds = fundsFor(p);
  const others = p.experiments.filter((x) => x.code !== e.code && isOpen(x.status));
  const inUse = new Map<string, string>();
  for (const x of others) for (const m of x.materials) if (m.adRef) inUse.set(m.adRef, x.code);
  const body: ExperimentDetailResponse = {
    ...buildEnvelope(ctx, p.ds, p.st, FILTERS),
    experiment: {
      id: e.code,
      title: e.title,
      hypothesis: e.hypothesis,
      variable: e.variable,
      kind: e.kind,
      status: e.status,
      product: {
        id: productApiId(e.productIndex),
        name: p.ds.productById.get(e.productIndex)?.name ?? "Produk",
        stage: stageOf(meta?.salesStatus ?? "inactive", meta?.readiness ?? "draft"),
      },
      owner: nameMap(names, e.ownerId),
      starts_on: e.startsOn,
      ends_on: e.endsOn,
      spend_cap: money(e.spendCap),
      loss_limit: money(e.lossLimit),
      target_cpa: e.targetCpa === null ? null : money(e.targetCpa),
      capacity: e.capacity,
      min_evidence: e.minEvidence,
      verdict: e.verdict,
      verdict_reason: e.verdictReason,
      review_on: e.reviewOn,
      review_note: e.reviewNote,
      revision: e.revision,
      created_at: e.createdAt,
      updated_at: e.updatedAt,
    },
    materials: materials(p, e),
    results: results(p, e),
    funds,
    available_after_start: funds && e.status === "draft" ? money(Number(funds.available) - e.spendCap) : null,
    decisions: e.decisions.map((d) => ({ id: d.id, verdict: d.verdict, reason: d.reason, review_on: d.reviewOn, decided_by: d.decidedBy, decided_at: d.decidedAt })),
    can_write: canWrite,
    allowed_actions: canWrite ? possibleActions(e.status) : [],
    held: canWrite ? heldFor(p, e, meas) : {},
    ad_options: ctxCan(ctx, "ads.read")
      ? p.ds.ads.filter((a) => a.product === e.productIndex).map((a) => ({ id: `AD-${String(a.id + 1).padStart(3, "0")}`, name: a.name, product_id: productApiId(a.product), in_use_by: inUse.get(`AD-${String(a.id + 1).padStart(3, "0")}`) ?? null }))
      : null,
    recommendations: { enabled: !p.metaHeld, reasons: p.metaReasons },
  };
  return body;
}

const notFound = () => errorJson(404, "NOT_FOUND", "Eksperimen tidak ditemukan.");
const CODE_RE = /^EXP-\d{3,}$/;

function find(p: ProdukContext, code: string): ExperimentRecord | null {
  if (!CODE_RE.test(code)) return null;
  const e = p.experiments.find((x) => x.code === code);
  return e && visibleExp(p, e) ? e : null;
}

export async function getExperiment(ctx: AuthContext, code: string): Promise<Response> {
  const p = await loadProduk(ctx);
  const e = find(p, code);
  return e ? json(await detail(p, e)) : notFound();
}

// ---------- tulis ----------

const money12 = z
  .union([z.number(), z.string().regex(/^\d{1,12}$/, "harus bilangan bulat rupiah")])
  .transform((v) => Number(v))
  .pipe(z.number().int("harus bilangan bulat").min(0).max(999_999_999_999));
const isoDate = z.string().refine(isIsoDate, "harus berformat YYYY-MM-DD");
const kind = z.enum(["creative", "offer", "audience", "landing", "price"]);
const material = z.object({
  arm: z.enum(["control", "variant"]),
  label: z.string().trim().min(1).max(120),
  ad_id: z.string().regex(/^AD-\d{3}$/, "ad_id harus berformat AD-001").nullable().optional(),
  note: z.string().trim().max(300).nullable().optional(),
});
const minEvidence = z.object({ min_orders: z.number().int().optional(), min_days: z.number().int().optional() }).strict();

const createSchema = z
  .object({
    product_id: z.string().regex(/^product-\d{1,6}$/),
    title: z.string().trim().max(120),
    hypothesis: z.string().trim().max(600),
    variable: z.string().trim().max(200),
    kind,
    starts_on: isoDate.nullable().optional(),
    ends_on: isoDate.nullable().optional(),
    spend_cap: money12,
    loss_limit: money12,
    target_cpa: money12.nullable().optional(),
    capacity: z.number().int().nullable().optional(),
    min_evidence: minEvidence.optional(),
    owner_id: z.string().min(1).max(64).nullable().optional(),
    review_on: isoDate.nullable().optional(),
    materials: z.array(material).max(20),
  })
  .strict();

const patchSchema = z
  .object({
    revision: z.number().int().min(1),
    title: z.string().trim().max(120).optional(),
    hypothesis: z.string().trim().max(600).optional(),
    variable: z.string().trim().max(200).optional(),
    kind: kind.optional(),
    starts_on: isoDate.nullable().optional(),
    ends_on: isoDate.nullable().optional(),
    spend_cap: money12.optional(),
    loss_limit: money12.optional(),
    target_cpa: money12.nullable().optional(),
    capacity: z.number().int().nullable().optional(),
    min_evidence: minEvidence.optional(),
    owner_id: z.string().min(1).max(64).nullable().optional(),
    review_on: isoDate.nullable().optional(),
    review_note: z.string().trim().max(500).nullable().optional(),
    materials: z.array(material).max(20).optional(),
  })
  .strict();

const actionSchema = z
  .object({
    revision: z.number().int().min(1),
    reason: z.string().trim().max(500).optional(),
    verdict: z.enum(["pass", "iterate", "stop", "insufficient"]).optional(),
    review_on: isoDate.nullable().optional(),
  })
  .strict();

const KEY_RE = /^[A-Za-z0-9._:-]{8,128}$/;
const conflict = () => errorJson(409, "CONFLICT", "Eksperimen sudah diubah oleh pengguna lain. Muat ulang untuk melihat revisi terbaru.");

type Mat = { arm: "control" | "variant"; label: string; ad_id?: string | null; note?: string | null };

/** Iklan materi harus terlihat, milik produk eksperimen, dan hanya bisa diubah oleh akun yang boleh melihat iklan. */
function checkMaterials(p: ProdukContext, productIndex: number, mats: readonly Mat[]): Response | null {
  const linked = mats.filter((m) => m.ad_id);
  if (linked.length > 0 && !ctxCan(p.ctx, "ads.read")) return errorJson(403, "FORBIDDEN", "Anda tidak memiliki akses ke data iklan untuk mengaitkan materi.");
  for (const m of linked) {
    const idx = parseAdId(m.ad_id!);
    const ad = idx === null ? undefined : p.ds.adById.get(idx);
    if (!ad) return unprocessable(`Iklan ${m.ad_id} tidak dikenal.`, "UNKNOWN_AD");
    if (ad.product !== productIndex) return unprocessable(`Iklan ${m.ad_id} bukan milik produk eksperimen ini.`, "AD_PRODUCT_MISMATCH");
  }
  return null;
}

const toMats = (mats: readonly Mat[]) => mats.map((m) => ({ arm: m.arm, label: m.label, adRef: m.ad_id ?? null, note: m.note ?? null }));

function failFrom(r: Extract<Saved<never>, { ok: false }>): Response {
  switch (r.reason) {
    case "conflict":
      return conflict();
    case "not_found":
      return notFound();
    case "funds":
      return errorJson(409, "FUNDS", "Dana tes tidak cukup untuk eksperimen ini.");
    case "ad_in_use":
      return errorJson(409, "AD_IN_USE", "Iklan materi sudah dipakai eksperimen terbuka lain.");
    case "owner_invalid":
      return unprocessable("PIC harus pengguna yang punya akses ke toko ini.", "OWNER_INVALID");
    case "unknown_product":
      return unprocessable("Produk tidak dikenal.", "UNKNOWN_PRODUCT");
    case "idem_conflict":
      return errorJson(409, "IDEMPOTENCY_CONFLICT", "Idempotency-Key sudah dipakai dengan isi yang berbeda.");
    default:
      return unprocessable("Perubahan ditolak.", String(r.reason).toUpperCase());
  }
}

export async function postExperiment(ctx: AuthContext, req: Request): Promise<Response> {
  const key = req.headers.get("idempotency-key");
  if (!key || !KEY_RE.test(key)) return unprocessable("Header Idempotency-Key wajib diisi (8–128 karakter huruf, angka, . _ : -).", "IDEMPOTENCY_KEY_REQUIRED");
  const body = await parseBody(req, createSchema);
  if (!body.ok) return body.response;
  const v = body.value;
  const p = await loadProduk(ctx);
  const productIndex = parseProductId(v.product_id);
  if (productIndex === null || !p.visible.has(productIndex)) return unprocessable("Produk tidak dikenal.", "UNKNOWN_PRODUCT");
  const mats = toMats(v.materials);
  const input: ExperimentInput = {
    productIndex,
    title: v.title,
    hypothesis: v.hypothesis,
    variable: v.variable,
    kind: v.kind,
    startsOn: v.starts_on ?? null,
    endsOn: v.ends_on ?? null,
    spendCap: v.spend_cap,
    lossLimit: v.loss_limit,
    targetCpa: v.target_cpa ?? null,
    capacity: v.capacity ?? null,
    minEvidence: v.min_evidence ?? {},
    ownerId: v.owner_id ?? null,
    reviewOn: v.review_on ?? null,
    materials: mats,
  };
  const err = checkExperimentFields({ ...input, minEvidence: { ...DEFAULT_MIN_EVIDENCE, ...input.minEvidence }, materials: mats });
  if (err) return unprocessable(err.message, err.code);
  const bad = checkMaterials(p, productIndex, v.materials);
  if (bad) return bad;
  const hash = createHash("sha256").update(JSON.stringify(v)).digest("hex");
  const saved = await p.store.createExperiment(p.ref, input, { key, hash }, { id: ctx.user.id, name: ctx.user.name });
  if (!saved.ok) return failFrom(saved);
  const fresh = await loadProduk(ctx);
  const e = fresh.experiments.find((x) => x.code === saved.value.code)!;
  return json(await detail(fresh, e), { status: saved.replay ? 200 : 201, headers: saved.replay ? { "Idempotent-Replay": "true" } : undefined });
}

export async function patchExperiment(ctx: AuthContext, code: string, req: Request): Promise<Response> {
  const body = await parseBody(req, patchSchema);
  if (!body.ok) return body.response;
  const v = body.value;
  const p = await loadProduk(ctx);
  const cur = find(p, code);
  if (!cur) return notFound();
  if (cur.revision !== v.revision) return conflict();
  if (v.materials) {
    const bad = checkMaterials(p, cur.productIndex, v.materials);
    if (bad) return bad;
    if (!ctxCan(ctx, "ads.read")) return errorJson(403, "FORBIDDEN", "Anda tidak memiliki akses ke data iklan untuk mengubah materi.");
  }
  const edit: ExperimentEdit = {
    title: v.title,
    hypothesis: v.hypothesis,
    variable: v.variable,
    kind: v.kind,
    startsOn: v.starts_on,
    endsOn: v.ends_on,
    spendCap: v.spend_cap,
    lossLimit: v.loss_limit,
    targetCpa: v.target_cpa,
    capacity: v.capacity,
    ownerId: v.owner_id,
    reviewOn: v.review_on,
    reviewNote: v.review_note,
    minEvidence: v.min_evidence,
    materials: v.materials ? toMats(v.materials) : undefined,
  };
  const plan = planExperimentEdit(cur, edit, p.now);
  if (!plan.ok) return errorJson(plan.status, plan.code, plan.message);
  const saved = await p.store.saveExperiment(p.ref, plan.next, v.revision, { budget: p.budget, actor: { id: ctx.user.id, name: ctx.user.name } });
  if (!saved.ok) return failFrom(saved);
  const fresh = await loadProduk(ctx);
  return json(await detail(fresh, fresh.experiments.find((x) => x.code === code)!));
}

const ACTIONS: readonly ExperimentAction[] = ["start", "pause", "resume", "conclude", "cancel"];

export async function postExperimentAction(ctx: AuthContext, code: string, action: string, req: Request): Promise<Response> {
  if (!ACTIONS.includes(action as ExperimentAction)) return errorJson(404, "NOT_FOUND", "Tindakan tidak dikenal.");
  const body = await parseBody(req, actionSchema);
  if (!body.ok) return body.response;
  const v = body.value;
  const p = await loadProduk(ctx);
  const cur = find(p, code);
  if (!cur) return notFound();
  if (cur.revision !== v.revision) return conflict();
  const meta = p.metas.find((m) => m.index === cur.productIndex);
  const others = p.experiments.filter((x) => x.code !== cur.code && isOpen(x.status));
  const meas = measure(p, cur);
  const plan = planExperimentAction(
    cur,
    {
      action: action as ExperimentAction,
      reason: v.reason,
      verdict: v.verdict,
      reviewOn: v.review_on,
      today: p.today,
      stage: stageOf(meta?.salesStatus ?? "inactive", meta?.readiness ?? "draft"),
      readiness: meta?.readiness ?? "draft",
      budget: p.budget,
      reservedByOthers: others.reduce((s, x) => s + x.spendCap, 0),
      metaStale: p.metaHeld,
      evidenceMet: ctxCan(ctx, "ads.read") && meas.evidenceMet,
      actor: ctx.user.name,
      decisionId: randomUUID(),
    },
    p.now,
  );
  if (!plan.ok) return errorJson(plan.status, plan.code, planMessage(ctx, plan));
  const saved = await p.store.saveExperiment(p.ref, plan.next, v.revision, { budget: p.budget, actor: { id: ctx.user.id, name: ctx.user.name } });
  if (!saved.ok) return failFrom(saved);
  const fresh = await loadProduk(ctx);
  return json(await detail(fresh, fresh.experiments.find((x) => x.code === code)!));
}

export type { ExperimentStatus };
