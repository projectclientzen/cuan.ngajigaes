// Layanan pipeline: daftar, draf (revisi 409), validasi server, simulasi, aktivasi terkunci, jeda/lanjut/batal/kembalikan versi
// dan Pantau. Semua operasi berbasis toko sesi (ctx.storeUuid); tidak ada ID toko dari klien.

import * as demo from "./demo";
import { z } from "zod";
import { reasonText, TRIGGER_EVENTS, type Definition } from "@/domain/pipeline/types";
import { buildTemplate, blankDefinition, TEMPLATE_IDS, TEMPLATES, type TemplateId } from "@/domain/pipeline/templates";
import { definitionSchema, hasErrors, validateDefinition, type Issue } from "@/domain/pipeline/validate";
import { SCENARIO_IDS, simulate as runSimulation, buildScenario, SCENARIO_LABEL, type SimResult } from "@/domain/pipeline/simulate";
import { MESSAGE_TEMPLATES, PURPOSE_LABEL } from "@/domain/pipeline/messages";
import { audit } from "@/server/audit";
import type { AuthContext } from "@/server/auth";
import { appendOutbox } from "@/server/db/outbox";
import { maybeOne, rows, toSafeInt, withTx, type Queryable } from "@/server/db/tx";
import { getEnv } from "@/server/env";
import { NAMA_PILIHAN } from "@/server/scalev/picker";
import { CrmError, crmNow, db, isUuid, labelName, parseId, requireContactScope, requireStoreUuid } from "./common";
import { cancelPipelineTokens, loadDefinition, processToken } from "./runtime";

// ---- Muatan ----

export const createSchema = z
  .object({
    name: z.string().trim().min(1, "nama alur wajib diisi").max(120),
    template: z.enum([...TEMPLATE_IDS, "blank"]).optional(),
    params: z
      .object({
        source_product_id: z.string().optional(),
        target_product_id: z.string().optional(),
        assignee_id: z.string().optional(),
      })
      .optional(),
    copy_from: z.string().optional(),
    /** Simpan salinan dari keadaan lokal (mis. setelah konflik 409). */
    definition: definitionSchema.optional(),
  })
  .refine((v) => [v.template, v.copy_from, v.definition].filter((x) => x !== undefined).length <= 1, { message: "pilih salah satu: template, copy_from atau definition" });

export const draftSchema = z.object({
  revision: z.number().int().min(1),
  steps: definitionSchema.shape.steps,
  edges: definitionSchema.shape.edges,
});

export const actionSchema = z.object({
  revision: z.number().int().min(1).optional(),
  reason: z.string().trim().max(300).optional(),
  target_version: z.number().int().min(1).optional(),
  scenario: z.enum(SCENARIO_IDS).optional(),
  source: z.enum(["draft", "active"]).optional(),
  definition: definitionSchema.optional(),
});

// ---- Util ----

const triggerOf = (d: Definition): string | null => {
  const t = d.steps.find((s) => s.kind === "trigger");
  const ev = (t?.config as { event?: string } | undefined)?.event;
  return ev && (TRIGGER_EVENTS as readonly string[]).includes(ev) ? ev : null;
};

async function ownedPipeline(q: Queryable, storeUuid: string, id: string, forUpdate = false) {
  const p = await maybeOne<{ id: string; name: string; kind: string; status: "draft" | "active" | "paused" | "archived"; owner_id: string | null; paused_at: Date | null; pause_reason: string | null; first_activated_at: Date | null }>(
    q,
    `select id, name, kind, status, owner_id, paused_at, pause_reason, first_activated_at from pipelines where id = $1 and store_id = $2 ${forUpdate ? "for update" : ""}`,
    [id, storeUuid],
  );
  if (!p) throw new CrmError(404, "NOT_FOUND", "Alur tidak ditemukan.");
  return p;
}

async function writeDefinition(tx: Queryable, storeUuid: string, workflowId: string, def: Definition): Promise<void> {
  await tx.query("delete from flow_edges where workflow_id = $1", [workflowId]);
  await tx.query("delete from steps where workflow_id = $1 and step_key <> all($2::text[])", [workflowId, def.steps.map((s) => s.step_key)]);
  for (const s of def.steps) {
    await tx.query(
      `insert into steps (store_id, workflow_id, step_key, kind, label, x, y, config) values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
       on conflict (workflow_id, step_key) do update set kind = excluded.kind, label = excluded.label, x = excluded.x, y = excluded.y, config = excluded.config`,
      [storeUuid, workflowId, s.step_key, s.kind, s.label, Math.round(s.x), Math.round(s.y), JSON.stringify(s.config)],
    );
  }
  const ids = new Map((await rows<{ id: string; step_key: string }>(tx, "select id, step_key from steps where workflow_id = $1", [workflowId])).map((r) => [r.step_key, r.id]));
  for (const e of def.edges) {
    await tx.query("insert into flow_edges (store_id, workflow_id, from_step_id, to_step_id, port) values ($1, $2, $3, $4, $5)", [storeUuid, workflowId, ids.get(e.from), ids.get(e.to), e.port]);
  }
}

/** Pemeriksaan yang butuh basis data: produk ada, PIC punya akses toko, tidak bentrok dengan alur aktif lain. */
export async function dbIssues(q: Queryable, storeUuid: string, pipelineId: string, def: Definition): Promise<Issue[]> {
  const issues: Issue[] = [];
  const push = (code: string, step_key: string, message: string) => issues.push({ code, level: "error", step_key, port: null, message });
  const uuidsIn = (v: unknown): string[] => (Array.isArray(v) ? v.filter(isUuid) : isUuid(v) ? [v] : []);

  const productRefs = new Map<string, Set<string>>(); // step_key -> ids
  const userRefs = new Map<string, string>();
  for (const s of def.steps) {
    const c = s.config as Record<string, unknown>;
    const ids = new Set<string>();
    if (s.kind === "trigger") uuidsIn(c.product_ids).forEach((x) => ids.add(x));
    if (s.kind === "offer") [c.source_product_id, c.target_product_id].filter(isUuid).forEach((x) => ids.add(x));
    if (s.kind === "message") uuidsIn(c.offer_product_id).forEach((x) => ids.add(x));
    if (s.kind === "condition") for (const r of (c.rules as { field?: string; value?: unknown }[]) ?? []) if (r.field === "contact.owns_product") uuidsIn(r.value).forEach((x) => ids.add(x));
    if (ids.size) productRefs.set(s.step_key, ids);
    if (s.kind === "task" && isUuid(c.assignee_id)) userRefs.set(s.step_key, c.assignee_id);
  }
  const all = [...new Set([...productRefs.values()].flatMap((s) => [...s]))];
  if (all.length) {
    const found = new Set((await rows<{ id: string }>(q, "select id from products where id = any($1::uuid[])", [all])).map((r) => r.id.toLowerCase()));
    for (const [k, ids] of productRefs) if ([...ids].some((i) => !found.has(i.toLowerCase()))) push("PRODUCT_MISSING", k, "Produk yang dipilih tidak ditemukan di katalog.");
  }
  if (userRefs.size) {
    const ok = new Set((await rows<{ user_id: string }>(q, "select distinct user_id from access_grants where store_id = $1 and user_id = any($2::uuid[])", [storeUuid, [...userRefs.values()]])).map((r) => r.user_id.toLowerCase()));
    for (const [k, u] of userRefs) if (!ok.has(u.toLowerCase())) push("ASSIGNEE_NO_ACCESS", k, "PIC tugas tidak punya akses ke toko ini.");
  }

  // Cegah dua alur aktif mengirim pesan untuk tujuan dan pemicu yang sama (PRD 08).
  const trig = triggerOf(def);
  const purposes = new Map<string, string>();
  for (const s of def.steps) if (s.kind === "message") purposes.set(String((s.config as { purpose?: string }).purpose), s.step_key);
  if (trig && purposes.size) {
    const mine = def.steps.find((s) => s.kind === "trigger")!;
    const myProducts = uuidsIn((mine.config as { product_ids?: unknown }).product_ids);
    const others = await rows<{ pipeline_id: string; name: string; purpose: string | null; product_ids: string[] | null }>(
      q,
      `select p.id as pipeline_id, p.name, m.config->>'purpose' as purpose, (select array(select jsonb_array_elements_text(t.config->'product_ids')) from steps t where t.workflow_id = w.id and t.kind = 'trigger') as product_ids
         from pipelines p join workflows w on w.pipeline_id = p.id and w.status = 'active'
         join steps m on m.workflow_id = w.id and m.kind = 'message'
        where p.store_id = $1 and p.id <> $2 and p.status in ('active', 'paused') and w.trigger_kind = $3`,
      [storeUuid, pipelineId, trig],
    );
    for (const o of others) {
      const step = o.purpose ? purposes.get(o.purpose) : undefined;
      if (!step) continue;
      const theirs = o.product_ids ?? [];
      const overlap = myProducts.length === 0 || theirs.length === 0 || myProducts.some((x) => theirs.map((t) => t.toLowerCase()).includes(x.toLowerCase()));
      if (overlap) push("CONFLICT_OTHER_PIPELINE", step, `Alur aktif "${o.name}" sudah mengirim pesan ${PURPOSE_LABEL[o.purpose as keyof typeof PURPOSE_LABEL] ?? o.purpose} untuk pemicu yang sama.`);
    }
  }
  return issues;
}

// ---- Daftar dan detail ----

export interface PipelineListItem {
  id: string;
  name: string;
  kind: string;
  status: "draft" | "active" | "paused" | "archived";
  active_version: number | null;
  draft_version: number | null;
  trigger_kind: string | null;
  participants: { running: number; done: number; cancelled: number };
  updated_at: string;
}

/** Saringan PIC: `$2` = ID pengguna (hanya peserta kontaknya) atau null (semua). */
const mine = (col: string) => `($2::uuid is null or ${col} in (select id from contacts where owner_id = $2))`;

export async function listPipelines(ctx: AuthContext) {
  if (!ctx.storeUuid) return demo.listPipelines();
  const storeUuid = requireStoreUuid(ctx);
  const ownerId = requireContactScope(ctx).assignedOnly ? ctx.user.id : null;
  const r = await rows<{
    id: string; name: string; kind: PipelineListItem["kind"]; status: PipelineListItem["status"]; updated_at: Date;
    active_version: number | null; draft_version: number | null; trigger_kind: string | null; running: string; done: string; cancelled: string;
  }>(
    db(),
    `select p.id, p.name, p.kind, p.status, p.updated_at,
            (select version from workflows w where w.pipeline_id = p.id and w.status = 'active') as active_version,
            (select version from workflows w where w.pipeline_id = p.id and w.status = 'draft') as draft_version,
            (select trigger_kind from workflows w where w.pipeline_id = p.id order by (w.status = 'active') desc, (w.status = 'draft') desc, w.version desc limit 1) as trigger_kind,
            (select count(*) from flow_tokens t join runs r on r.id = t.run_id where r.pipeline_id = p.id and ${mine("t.contact_id")} and t.state in ('active','waiting','held'))::text as running,
            (select count(*) from flow_tokens t join runs r on r.id = t.run_id where r.pipeline_id = p.id and ${mine("t.contact_id")} and t.state = 'done')::text as done,
            (select count(*) from flow_tokens t join runs r on r.id = t.run_id where r.pipeline_id = p.id and ${mine("t.contact_id")} and t.state in ('cancelled','failed'))::text as cancelled
       from pipelines p where p.store_id = $1 and p.status <> 'archived' order by p.created_at, p.name`,
    [storeUuid, ownerId],
  );
  const pipelines: PipelineListItem[] = r.map((x) => ({
    id: x.id, name: x.name, kind: x.kind, status: x.status, active_version: x.active_version, draft_version: x.draft_version, trigger_kind: x.trigger_kind,
    participants: { running: toSafeInt(x.running), done: toSafeInt(x.done), cancelled: toSafeInt(x.cancelled) },
    updated_at: x.updated_at.toISOString(),
  }));
  return { pipelines, templates: TEMPLATES, scenarios: SCENARIO_IDS.map((id) => ({ id, ...SCENARIO_LABEL[id] })) };
}

export interface VersionRow {
  id: string;
  version: number;
  status: "draft" | "active" | "superseded" | "retired";
  revision: number;
  published_at: string | null;
  change_note: string | null;
  updated_at: string;
  participants: { running: number; done: number; cancelled: number };
}

async function versionsOf(q: Queryable, pipelineId: string, ownerId: string | null = null): Promise<VersionRow[]> {
  const r = await rows<{ id: string; version: number; status: VersionRow["status"]; revision: number; published_at: Date | null; change_note: string | null; updated_at: Date; running: string; done: string; cancelled: string }>(
    q,
    `select w.id, w.version, w.status, w.revision, w.published_at, w.change_note, w.updated_at,
            (select count(*) from flow_tokens t where t.workflow_id = w.id and ${mine("t.contact_id")} and t.state in ('active','waiting','held'))::text as running,
            (select count(*) from flow_tokens t where t.workflow_id = w.id and ${mine("t.contact_id")} and t.state = 'done')::text as done,
            (select count(*) from flow_tokens t where t.workflow_id = w.id and ${mine("t.contact_id")} and t.state in ('cancelled','failed'))::text as cancelled
       from workflows w where w.pipeline_id = $1 order by w.version desc`,
    [pipelineId, ownerId],
  );
  return r.map((x) => ({
    id: x.id, version: x.version, status: x.status, revision: x.revision, published_at: x.published_at?.toISOString() ?? null, change_note: x.change_note,
    updated_at: x.updated_at.toISOString(), participants: { running: toSafeInt(x.running), done: toSafeInt(x.done), cancelled: toSafeInt(x.cancelled) },
  }));
}

export async function getPipeline(ctx: AuthContext, rawId: string) {
  if (!ctx.storeUuid) return demo.getPipeline(rawId);
  const storeUuid = requireStoreUuid(ctx);
  const ownerId = requireContactScope(ctx).assignedOnly ? ctx.user.id : null;
  const id = parseId(rawId, "Alur");
  const p = await ownedPipeline(db(), storeUuid, id);
  const versions = await versionsOf(db(), id, ownerId);
  const draftV = versions.find((v) => v.status === "draft");
  const activeV = versions.find((v) => v.status === "active");
  const draft = draftV ? { ...draftV, definition: stripIds(await loadDefinition(db(), draftV.id)) } : null;
  const active = activeV ? { ...activeV, definition: stripIds(await loadDefinition(db(), activeV.id)) } : null;
  const target = draft?.definition ?? active?.definition ?? null;
  return {
    pipeline: { id: p.id, name: p.name, kind: p.kind, status: p.status, paused_at: p.paused_at?.toISOString() ?? null, pause_reason: p.pause_reason },
    versions,
    draft,
    active,
    issues: target ? validateDefinition(target) : [],
    options: await crmOptions(ctx),
  };
}

const stripIds = (d: Definition & { stepIds?: unknown; edgeIds?: unknown }): Definition => ({ steps: d.steps, edges: d.edges });

/** Pilihan untuk editor dan dialog: produk, PIC, template pesan. Tanpa PII. */
export async function crmOptions(ctx: AuthContext) {
  if (!ctx.storeUuid) return demo.crmOptions();
  const storeUuid = requireStoreUuid(ctx);
  requireContactScope(ctx);
  const products = await rows<{ id: string; name: string; sku: string }>(
    db(),
    `select p.id, ${NAMA_PILIHAN} as name, p.sku from products p join product_map m on m.product_id = p.id where m.store_id = $1 order by p.name`,
    [storeUuid],
  );
  const users = await rows<{ id: string; display_name: string }>(
    db(),
    "select distinct u.id, u.display_name from users u join access_grants g on g.user_id = u.id where g.store_id = $1 and u.active order by u.display_name",
    [storeUuid],
  );
  return {
    products,
    users: users.map((u) => ({ id: u.id, name: u.display_name })),
    message_templates: MESSAGE_TEMPLATES.map((t) => ({ key: t.key, version: t.version, purpose: t.purpose, title: t.title, body: t.body, variables: Object.fromEntries(Object.entries(t.variables).map(([k, v]) => [k, [...v]])) })),
  };
}

// ---- Tulis ----

export async function createPipeline(ctx: AuthContext, input: z.output<typeof createSchema>) {
  if (!ctx.storeUuid) return demo.createPipeline(input);
  const storeUuid = requireStoreUuid(ctx);
  requireContactScope(ctx);
  let def: Definition;
  let kind: string = "custom";
  if (input.copy_from) {
    const srcId = parseId(input.copy_from, "Alur asal");
    const src = await ownedPipeline(db(), storeUuid, srcId);
    const wf = await maybeOne<{ id: string }>(db(), "select id from workflows where pipeline_id = $1 order by (status = 'draft') desc, (status = 'active') desc, version desc limit 1", [srcId]);
    if (!wf) throw new CrmError(404, "NOT_FOUND", "Alur asal belum punya versi.");
    def = stripIds(await loadDefinition(db(), wf.id));
    kind = src.kind;
  } else if (input.definition) {
    def = input.definition as Definition;
  } else if (input.template && input.template !== "blank") {
    const info = TEMPLATES.find((t) => t.id === input.template)!;
    const p = input.params ?? {};
    for (const k of ["source_product_id", "target_product_id"] as const) if (p[k] && !isUuid(p[k])) throw new CrmError(422, "VALIDATION", `${k}: harus berupa ID produk`);
    if (p.assignee_id && !isUuid(p.assignee_id) && p.assignee_id !== "deal_owner") throw new CrmError(422, "VALIDATION", "assignee_id tidak valid");
    def = buildTemplate(input.template as TemplateId, p);
    kind = info.kind;
  } else {
    def = blankDefinition();
  }

  return withTx(async (tx) => {
    const p = await maybeOne<{ id: string }>(tx, "insert into pipelines (store_id, name, kind, owner_id) values ($1, $2, $3, $4) returning id", [storeUuid, input.name, kind, ctx.user.id]);
    const wf = await maybeOne<{ id: string }>(
      tx,
      "insert into workflows (store_id, pipeline_id, version, status, trigger_kind, author_id) values ($1, $2, 1, 'draft', $3, $4) returning id",
      [storeUuid, p!.id, triggerOf(def), ctx.user.id],
    );
    await writeDefinition(tx, storeUuid, wf!.id, def);
    await audit(tx, { action: "pipeline.create", entity: "pipeline", entityId: p!.id, storeUuid, actorId: ctx.user.id, after: { template: input.template ?? null, copied: !!input.copy_from, steps: def.steps.length } });
    await appendOutbox(tx, storeUuid, "pipeline", p!.id);
    return { id: p!.id, workflow_id: wf!.id, version: 1, revision: 1 };
  });
}

/** Buat draf baru (versi berikutnya) dari versi aktif supaya dapat diubah. Versi aktif tidak tersentuh. */
export async function newDraft(ctx: AuthContext, rawId: string) {
  if (!ctx.storeUuid) return demo.newDraft(rawId);
  const storeUuid = requireStoreUuid(ctx);
  const id = parseId(rawId, "Alur");
  return withTx(async (tx) => {
    await ownedPipeline(tx, storeUuid, id, true);
    const existing = await maybeOne<{ id: string; revision: number; version: number }>(tx, "select id, revision, version from workflows where pipeline_id = $1 and status = 'draft'", [id]);
    if (existing) return { id: existing.id, version: existing.version, revision: existing.revision, created: false };
    const src = await maybeOne<{ id: string }>(tx, "select id from workflows where pipeline_id = $1 and status = 'active'", [id]);
    const base = src ?? (await maybeOne<{ id: string }>(tx, "select id from workflows where pipeline_id = $1 order by version desc limit 1", [id]));
    if (!base) throw new CrmError(404, "NOT_FOUND", "Alur belum punya versi.");
    const def = stripIds(await loadDefinition(tx, base.id));
    const next = await maybeOne<{ v: number }>(tx, "select coalesce(max(version), 0) + 1 as v from workflows where pipeline_id = $1", [id]);
    const wf = await maybeOne<{ id: string }>(
      tx,
      "insert into workflows (store_id, pipeline_id, version, status, trigger_kind, author_id) values ($1, $2, $3, 'draft', $4, $5) returning id",
      [storeUuid, id, next!.v, triggerOf(def), ctx.user.id],
    );
    await writeDefinition(tx, storeUuid, wf!.id, def);
    await audit(tx, { action: "pipeline.new_draft", entity: "pipeline", entityId: id, storeUuid, actorId: ctx.user.id, after: { version: next!.v } });
    await appendOutbox(tx, storeUuid, "pipeline", id);
    return { id: wf!.id, version: next!.v, revision: 1, created: true };
  });
}

/** Simpan draf dengan pemeriksaan revisi. Dua penyunting bersamaan: yang kedua menerima 409 dan draf tidak tertimpa. */
export async function saveDraft(ctx: AuthContext, rawId: string, input: z.output<typeof draftSchema>) {
  if (!ctx.storeUuid) return demo.saveDraft(rawId, input);
  const storeUuid = requireStoreUuid(ctx);
  const id = parseId(rawId, "Alur");
  const def: Definition = { steps: input.steps as Definition["steps"], edges: input.edges as Definition["edges"] };
  return withTx(async (tx) => {
    await ownedPipeline(tx, storeUuid, id);
    const wf = await maybeOne<{ id: string; revision: number; version: number; updated_at: Date; author_id: string | null }>(
      tx,
      "select id, revision, version, updated_at, author_id from workflows where pipeline_id = $1 and status = 'draft' for update",
      [id],
    );
    if (!wf) throw new CrmError(409, "NO_DRAFT", "Tidak ada draf yang bisa diubah. Buat draf baru dari versi aktif.");
    if (wf.revision !== input.revision) {
      throw new CrmError(409, "REVISION_CONFLICT", "Draf sudah diubah di tempat lain. Muat versi terbaru atau simpan salinan.", {
        current_revision: wf.revision,
        saved_at: wf.updated_at.toISOString(),
        options: ["reload", "save_copy"],
      });
    }
    await writeDefinition(tx, storeUuid, wf.id, def);
    const upd = await maybeOne<{ revision: number; updated_at: Date }>(
      tx,
      "update workflows set revision = revision + 1, trigger_kind = $2, author_id = $3 where id = $1 returning revision, updated_at",
      [wf.id, triggerOf(def), ctx.user.id],
    );
    await tx.query("update pipelines set updated_at = now() where id = $1", [id]);
    await audit(tx, { action: "pipeline.draft_save", entity: "pipeline", entityId: id, storeUuid, actorId: ctx.user.id, after: { revision: upd!.revision, steps: def.steps.length, edges: def.edges.length } });
    await appendOutbox(tx, storeUuid, "pipeline", id);
    const issues = [...validateDefinition(def), ...(await dbIssues(tx, storeUuid, id, def))];
    return { revision: upd!.revision, saved_at: upd!.updated_at.toISOString(), issues };
  });
}

export async function renamePipeline(ctx: AuthContext, rawId: string, name: string) {
  if (!ctx.storeUuid) return demo.renamePipeline(rawId, name);
  const storeUuid = requireStoreUuid(ctx);
  const id = parseId(rawId, "Alur");
  const clean = name.trim();
  if (!clean || clean.length > 120) throw new CrmError(422, "VALIDATION", "Nama alur 1–120 karakter.");
  return withTx(async (tx) => {
    await ownedPipeline(tx, storeUuid, id, true);
    await tx.query("update pipelines set name = $2 where id = $1", [id, clean]);
    await audit(tx, { action: "pipeline.rename", entity: "pipeline", entityId: id, storeUuid, actorId: ctx.user.id });
    await appendOutbox(tx, storeUuid, "pipeline", id);
    return { ok: true };
  });
}

async function targetDefinition(q: Queryable, storeUuid: string, id: string, source: "draft" | "active" | undefined): Promise<{ def: Definition; workflowId: string; status: string; revision: number }> {
  await ownedPipeline(q, storeUuid, id);
  const wf = await maybeOne<{ id: string; status: string; revision: number }>(
    q,
    `select id, status, revision from workflows where pipeline_id = $1 and status = any($2::text[]) order by (status = 'draft') desc limit 1`,
    [id, source === "draft" ? ["draft"] : source === "active" ? ["active"] : ["draft", "active"]],
  );
  if (!wf) throw new CrmError(404, "NOT_FOUND", "Belum ada versi yang bisa diperiksa.");
  return { def: stripIds(await loadDefinition(q, wf.id)), workflowId: wf.id, status: wf.status, revision: wf.revision };
}

export async function validatePipeline(ctx: AuthContext, rawId: string, input: z.output<typeof actionSchema>) {
  if (!ctx.storeUuid) return demo.validatePipeline(rawId, input);
  const storeUuid = requireStoreUuid(ctx);
  requireContactScope(ctx);
  const id = parseId(rawId, "Alur");
  const t = await targetDefinition(db(), storeUuid, id, input.source);
  const issues = [...validateDefinition(t.def), ...(await dbIssues(db(), storeUuid, id, t.def))];
  return { valid: !hasErrors(issues), issues, revision: t.revision, status: t.status };
}

/** Simulasi: murni dan tanpa efek samping (tidak menulis apa pun, tidak ada panggilan keluar). */
export async function simulatePipeline(ctx: AuthContext, rawId: string, input: z.output<typeof actionSchema>): Promise<{ result: SimResult; issues: Issue[] }> {
  if (!ctx.storeUuid) return demo.simulatePipeline(rawId, input);
  const storeUuid = requireStoreUuid(ctx);
  requireContactScope(ctx);
  const id = parseId(rawId, "Alur");
  const scenario = input.scenario ?? "baseline";
  const def = input.definition ? (input.definition as Definition) : (await targetDefinition(db(), storeUuid, id, input.source)).def;
  return { result: runSimulation(def, scenario), issues: validateDefinition(def) };
}

export { buildScenario };

/** Aktivasi: kunci versi. Gagal validasi -> 422 dan versi aktif sebelumnya tetap berjalan (tidak ada yang berubah). */
export async function activatePipeline(ctx: AuthContext, rawId: string, input: z.output<typeof actionSchema>, key: string | null) {
  if (!ctx.storeUuid) return demo.activatePipeline(rawId, input, key);
  const storeUuid = requireStoreUuid(ctx);
  const id = parseId(rawId, "Alur");
  if (key && key.length > 120) throw new CrmError(422, "VALIDATION", "Idempotency-Key terlalu panjang.");
  const now = await crmNow(storeUuid);
  return withTx(async (tx) => {
    const p = await ownedPipeline(tx, storeUuid, id, true);
    if (key) {
      const done = await maybeOne<{ version: number }>(tx, "select version from workflows where pipeline_id = $1 and activation_key = $2", [id, key]);
      if (done) return { replayed: true, version: done.version, status: p.status };
    }
    const draft = await maybeOne<{ id: string; revision: number; version: number }>(tx, "select id, revision, version from workflows where pipeline_id = $1 and status = 'draft' for update", [id]);
    if (!draft) throw new CrmError(409, "NO_DRAFT", "Tidak ada draf untuk diaktifkan. Mungkin sudah diaktifkan dari layar lain.");
    if (input.revision !== undefined && input.revision !== draft.revision) {
      throw new CrmError(409, "REVISION_CONFLICT", "Draf berubah setelah Anda meninjaunya. Tinjau ulang sebelum mengaktifkan.", { current_revision: draft.revision });
    }
    const def = stripIds(await loadDefinition(tx, draft.id));
    const issues = [...validateDefinition(def), ...(await dbIssues(tx, storeUuid, id, def))];
    if (hasErrors(issues)) {
      throw new CrmError(422, "VALIDATION_FAILED", "Aktivasi ditolak. Perbaiki blok yang ditandai. Versi aktif sebelumnya tetap berjalan.", { issues });
    }
    const prev = await maybeOne<{ id: string; version: number; running: string }>(
      tx,
      `select w.id, w.version, (select count(*) from flow_tokens t where t.workflow_id = w.id and t.state in ('active','waiting','held'))::text as running
         from workflows w where w.pipeline_id = $1 and w.status = 'active' for update`,
      [id],
    );
    if (prev) await tx.query("update workflows set status = 'superseded' where id = $1", [prev.id]);
    await tx.query(
      "update workflows set status = 'active', published_at = $2, approved_by = $3, mode = $4, activation_key = $5, change_note = $6 where id = $1",
      [draft.id, now, ctx.user.id, getEnv().simulation ? "simulation" : "production", key, input.reason ?? null],
    );
    await tx.query("update pipelines set status = case when status = 'paused' then 'paused' else 'active' end, first_activated_at = coalesce(first_activated_at, $2) where id = $1", [id, now]);
    await audit(tx, { action: "pipeline.activate", entity: "pipeline", entityId: id, storeUuid, actorId: ctx.user.id, reason: input.reason ?? null, before: { version: prev?.version ?? null }, after: { version: draft.version, participants_in_previous: prev ? toSafeInt(prev.running) : 0 } });
    await appendOutbox(tx, storeUuid, "pipeline", id);
    return { replayed: false, version: draft.version, previous_version: prev?.version ?? null, participants_in_previous: prev ? toSafeInt(prev.running) : 0, status: p.status === "paused" ? "paused" : "active" };
  });
}

export async function pausePipeline(ctx: AuthContext, rawId: string, reason: string | undefined) {
  if (!ctx.storeUuid) return demo.pausePipeline(rawId, reason);
  const storeUuid = requireStoreUuid(ctx);
  const id = parseId(rawId, "Alur");
  if (!reason) throw new CrmError(422, "VALIDATION", "Isi alasan menjeda alur.");
  return withTx(async (tx) => {
    const p = await ownedPipeline(tx, storeUuid, id, true);
    if (p.status !== "active") throw new CrmError(409, "BAD_STATE", p.status === "paused" ? "Alur sudah dijeda." : "Hanya alur aktif yang bisa dijeda.");
    const now = await crmNow(storeUuid, tx);
    await tx.query("update pipelines set status = 'paused', paused_at = $2, paused_by = $3, pause_reason = $4 where id = $1", [id, now, ctx.user.id, reason]);
    await audit(tx, { action: "pipeline.pause", entity: "pipeline", entityId: id, storeUuid, actorId: ctx.user.id, reason });
    await appendOutbox(tx, storeUuid, "pipeline", id);
    return { status: "paused" as const };
  });
}

export async function resumePipeline(ctx: AuthContext, rawId: string, reason: string | undefined) {
  if (!ctx.storeUuid) return demo.resumePipeline(rawId);
  const storeUuid = requireStoreUuid(ctx);
  const id = parseId(rawId, "Alur");
  const out = await withTx(async (tx) => {
    const p = await ownedPipeline(tx, storeUuid, id, true);
    if (p.status !== "paused") throw new CrmError(409, "BAD_STATE", "Alur tidak sedang dijeda.");
    await tx.query("update pipelines set status = 'active', paused_at = null, paused_by = null, pause_reason = null where id = $1", [id]);
    await audit(tx, { action: "pipeline.resume", entity: "pipeline", entityId: id, storeUuid, actorId: ctx.user.id, reason: reason ?? null });
    await appendOutbox(tx, storeUuid, "pipeline", id);
    return { status: "active" as const };
  });
  // Saat lanjut, periksa ulang izin, status bayar dan jatuh tempo setiap peserta (PRD 08): jalankan token sekarang.
  const now = await crmNow(storeUuid);
  const ids = await rows<{ id: string }>(
    db(),
    "select t.id from flow_tokens t join runs r on r.id = t.run_id where r.pipeline_id = $1 and t.state in ('active','waiting','held') limit 500",
    [id],
  );
  let processed = 0;
  for (const t of ids) if ((await processToken(db(), t.id, now)).changed) processed++;
  return { ...out, reevaluated: processed };
}

export async function cancelPipeline(ctx: AuthContext, rawId: string, reason: string | undefined) {
  if (!ctx.storeUuid) return demo.cancelPipeline(rawId, reason);
  const storeUuid = requireStoreUuid(ctx);
  const id = parseId(rawId, "Alur");
  if (!reason) throw new CrmError(422, "VALIDATION", "Isi alasan membatalkan sisa pekerjaan.");
  return withTx(async (tx) => {
    await ownedPipeline(tx, storeUuid, id, true);
    const now = await crmNow(storeUuid, tx);
    const n = await cancelPipelineTokens(tx, storeUuid, id, now);
    await audit(tx, { action: "pipeline.cancel", entity: "pipeline", entityId: id, storeUuid, actorId: ctx.user.id, reason, after: { cancelled: n } });
    await appendOutbox(tx, storeUuid, "pipeline", id);
    return { cancelled: n };
  });
}

/** Kembalikan versi lama sebagai versi aktif untuk pemicu BERIKUTNYA. Peserta yang sudah dibatalkan tidak hidup lagi. */
export async function rollbackPipeline(ctx: AuthContext, rawId: string, targetVersion: number | undefined, reason: string | undefined) {
  if (!ctx.storeUuid) return demo.rollbackPipeline(rawId, targetVersion, reason);
  const storeUuid = requireStoreUuid(ctx);
  const id = parseId(rawId, "Alur");
  if (!targetVersion) throw new CrmError(422, "VALIDATION", "Pilih versi tujuan.");
  if (!reason) throw new CrmError(422, "VALIDATION", "Isi alasan mengembalikan versi.");
  return withTx(async (tx) => {
    await ownedPipeline(tx, storeUuid, id, true);
    const target = await maybeOne<{ id: string; status: string }>(tx, "select id, status from workflows where pipeline_id = $1 and version = $2 for update", [id, targetVersion]);
    if (!target) throw new CrmError(404, "NOT_FOUND", "Versi tidak ditemukan.");
    if (target.status !== "superseded") throw new CrmError(409, "BAD_STATE", "Hanya versi lama (diganti) yang dapat dikembalikan.");
    const def = stripIds(await loadDefinition(tx, target.id));
    const issues = [...validateDefinition(def), ...(await dbIssues(tx, storeUuid, id, def))];
    if (hasErrors(issues)) throw new CrmError(422, "VALIDATION_FAILED", "Versi tujuan tidak lagi valid.", { issues });
    const cur = await maybeOne<{ id: string; version: number }>(tx, "select id, version from workflows where pipeline_id = $1 and status = 'active' for update", [id]);
    if (cur) await tx.query("update workflows set status = 'superseded' where id = $1", [cur.id]);
    await tx.query("update workflows set status = 'active' where id = $1", [target.id]);
    await tx.query("update pipelines set status = case when status = 'paused' then 'paused' else 'active' end, first_activated_at = coalesce(first_activated_at, now()) where id = $1", [id]);
    await audit(tx, { action: "pipeline.rollback", entity: "pipeline", entityId: id, storeUuid, actorId: ctx.user.id, reason, before: { version: cur?.version ?? null }, after: { version: targetVersion } });
    await appendOutbox(tx, storeUuid, "pipeline", id);
    return { version: targetVersion, previous_version: cur?.version ?? null };
  });
}

// ---- Pantau ----

export const monitorSchema = z.object({
  version: z.coerce.number().int().min(1).optional(),
  step: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/).optional(),
  cursor: z.coerce.number().int().min(0).max(100000).default(0),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export interface Participant {
  token_id: string;
  contact_id: string;
  name: string | null;
  initials: string;
  deal_stage: string;
  state: string;
  step_key: string;
  entered_at: string;
  resume_at: string | null;
  wait_kind: string | null;
  recheck_count: number;
  /** Penjelasan manusiawi mengapa peserta menunggu, ditahan atau berhenti. */
  reason_code: string | null;
  reason: string;
  version: number;
}

import { explain } from "./explain";
export { explain };

export async function monitorPipeline(ctx: AuthContext, rawId: string, input: z.output<typeof monitorSchema>) {
  if (!ctx.storeUuid) return demo.monitorPipeline(ctx, rawId, input);
  const storeUuid = requireStoreUuid(ctx);
  const ownerId = requireContactScope(ctx).assignedOnly ? ctx.user.id : null;
  const id = parseId(rawId, "Alur");
  const p = await ownedPipeline(db(), storeUuid, id);
  const versions = await versionsOf(db(), id, ownerId);
  const pick = input.version ? versions.find((v) => v.version === input.version) : (versions.find((v) => v.status === "active") ?? versions[0]);
  if (!pick) throw new CrmError(404, "NOT_FOUND", "Versi tidak ditemukan.");
  const def = stripIds(await loadDefinition(db(), pick.id));

  const perStep = await rows<{ step_key: string; state: string; n: string; oldest: Date | null }>(
    db(),
    `select s.step_key, t.state, count(*)::text as n, min(t.entered_step_at) as oldest
       from flow_tokens t join steps s on s.id = t.current_step_id where t.workflow_id = $1 and ${mine("t.contact_id")} group by s.step_key, t.state`,
    [pick.id, ownerId],
  );
  const edges = await rows<{ from_key: string; to_key: string; port: string; n: string }>(
    db(),
    `select f.step_key as from_key, g.step_key as to_key, e.port, count(h.id)::text as n
       from flow_edges e join steps f on f.id = e.from_step_id join steps g on g.id = e.to_step_id
       left join flow_history h on h.edge_id = e.id and ($2::uuid is null or h.token_id in (select t.id from flow_tokens t where ${mine("t.contact_id")}))
      where e.workflow_id = $1 group by f.step_key, g.step_key, e.port`,
    [pick.id, ownerId],
  );
  const outcomes = await rows<{ state: string; outcome: string | null; n: string }>(
    db(),
    `select state, outcome, count(*)::text as n from flow_tokens where workflow_id = $1 and ${mine("contact_id")} and state in ('done','cancelled','failed') group by state, outcome order by count(*) desc`,
    [pick.id, ownerId],
  );

  const steps: Record<string, { running: number; waiting: number; held: number; done: number; cancelled: number; oldest_wait_at: string | null }> = {};
  for (const s of def.steps) steps[s.step_key] = { running: 0, waiting: 0, held: 0, done: 0, cancelled: 0, oldest_wait_at: null };
  for (const r of perStep) {
    const s = steps[r.step_key];
    if (!s) continue;
    const n = toSafeInt(r.n);
    if (r.state === "active") s.running += n;
    else if (r.state === "waiting") s.waiting += n;
    else if (r.state === "held") s.held += n;
    else if (r.state === "done") s.done += n;
    else s.cancelled += n;
    if ((r.state === "waiting" || r.state === "held") && r.oldest && (!s.oldest_wait_at || r.oldest.toISOString() < s.oldest_wait_at)) s.oldest_wait_at = r.oldest.toISOString();
  }

  let participants: Participant[] = [];
  let nextCursor: number | null = null;
  if (input.step) {
    if (!steps[input.step]) throw new CrmError(404, "NOT_FOUND", "Blok tidak ditemukan pada versi ini.");
    const list = await rows<{ id: string; contact_id: string; display_name: string; stage: string; state: string; outcome: string | null; step_key: string; entered_step_at: Date; resume_at: Date | null; wait_kind: string | null; recheck_count: number }>(
      db(),
      `select t.id, t.contact_id, c.display_name, d.stage, t.state, t.outcome, s.step_key, t.entered_step_at, t.resume_at, t.wait_kind, t.recheck_count
         from flow_tokens t join steps s on s.id = t.current_step_id join contacts c on c.id = t.contact_id join deals d on d.id = t.deal_id
        where t.workflow_id = $1 and s.step_key = $2 and ($5::uuid is null or c.owner_id = $5) order by t.entered_step_at desc, t.id limit $3 offset $4`,
      [pick.id, input.step, input.limit + 1, input.cursor, ownerId],
    );
    const page = list.slice(0, input.limit);
    nextCursor = list.length > input.limit ? input.cursor + input.limit : null;
    participants = page.map((t) => {
      const e = explain(t, p.status === "paused");
      const name = labelName(ctx, t.display_name);
      return {
        token_id: t.id, contact_id: t.contact_id, name, initials: name ? name.replace(/\*/g, "").split(/\s+/).map((x) => x[0]).slice(0, 2).join("").toUpperCase() : "?",
        deal_stage: t.stage, state: t.state, step_key: t.step_key, entered_at: t.entered_step_at.toISOString(), resume_at: t.resume_at?.toISOString() ?? null,
        wait_kind: t.wait_kind, recheck_count: t.recheck_count, reason_code: e.code, reason: e.text, version: pick.version,
      };
    });
  }

  return {
    pipeline: { id: p.id, name: p.name, status: p.status, paused_at: p.paused_at?.toISOString() ?? null, pause_reason: p.pause_reason },
    version: { id: pick.id, version: pick.version, status: pick.status },
    versions,
    definition: def,
    steps,
    edges: edges.map((e) => ({ from: e.from_key, to: e.to_key, port: e.port, count: toSafeInt(e.n) })),
    outcomes: outcomes.map((o) => ({ state: o.state, outcome: o.outcome, count: toSafeInt(o.n), reason: reasonText(o.outcome ?? o.state) })),
    participants,
    next_cursor: nextCursor,
    // Jumlah lintasan, bukan kontak unik: satu kontak dapat melewati beberapa cabang atau alur (PRD frontend 7).
    denominators: { edge_counts: "jumlah lintasan (token) pada garis, bukan kontak unik", step_counts: "Peserta di blok saat ini menurut status" },
  };
}
