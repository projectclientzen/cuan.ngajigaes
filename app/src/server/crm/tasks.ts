// Tugas CS dan perpindahan tahap manual peluang. Status lunas dilindungi: tahap menang hanya berubah lewat bukti
// pembayaran (runtime.syncDealPayments), tidak pernah lewat API ini.

import * as demo from "./demo";
import { z } from "zod";
import { MANUAL_STAGES, stageAllowed } from "@/domain/pipeline/config";
import { audit } from "@/server/audit";
import { ctxCan, type AuthContext } from "@/server/auth";
import { appendOutbox } from "@/server/db/outbox";
import { maybeOne, rows, toSafeInt, withTx } from "@/server/db/tx";
import { CrmError, crmNow, db, isUuid, labelName, parseId, requireContactScope, requireStoreUuid } from "./common";
import { cancelDealWork } from "./runtime";

export const taskListSchema = z.object({
  filter: z.enum(["open", "late", "unassigned", "done", "all"]).default("open"),
  scope: z.enum(["mine", "all"]).optional(),
  cursor: z.coerce.number().int().min(0).max(1_000_000).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export async function listTasks(ctx: AuthContext, input: z.output<typeof taskListSchema>) {
  if (!ctx.storeUuid) return demo.listTasks(ctx, input);
  const storeUuid = requireStoreUuid(ctx);
  const { assignedOnly } = requireContactScope(ctx);
  const now = await crmNow(storeUuid);
  const args: unknown[] = [storeUuid];
  const where = ["t.store_id = $1"];
  // CS (dan PIC terbatas) hanya melihat tugas penugasannya; pemilik memilih saya/semua.
  const mine = assignedOnly || (input.scope ?? (ctx.user.roles.includes("owner") ? "all" : "mine")) === "mine";
  if (assignedOnly) {
    args.push(ctx.user.id);
    where.push(`(t.assignee_id = $${args.length} or c.owner_id = $${args.length})`);
  } else if (mine) {
    args.push(ctx.user.id);
    where.push(`t.assignee_id = $${args.length}`);
  }
  if (input.filter === "open") where.push("t.status = 'open'");
  if (input.filter === "done") where.push("t.status = 'done'");
  if (input.filter === "unassigned") where.push("t.status = 'open' and t.assignee_id is null");
  if (input.filter === "late") {
    args.push(now);
    where.push(`t.status = 'open' and t.due_at is not null and t.due_at < $${args.length}`);
  }
  const cond = where.join(" and ");
  const total = await maybeOne<{ n: string }>(db(), `select count(*)::text as n from tasks t left join contacts c on c.id = t.contact_id where ${cond}`, args);
  args.push(input.limit + 1, input.cursor);
  const list = await rows<{
    id: string; title: string; kind: string; status: string; due_at: Date | null; note: string | null; assignee_id: string | null; assignee_name: string | null;
    contact_id: string | null; display_name: string | null; deal_id: string | null; stage: string | null;
  }>(
    db(),
    `select t.id, t.title, t.kind, t.status, t.due_at, t.note, t.assignee_id, u.display_name as assignee_name, t.contact_id, c.display_name, t.deal_id, d.stage
       from tasks t left join contacts c on c.id = t.contact_id left join users u on u.id = t.assignee_id left join deals d on d.id = t.deal_id
      where ${cond} order by t.due_at nulls last, t.created_at, t.id limit $${args.length - 1} offset $${args.length}`,
    args,
  );
  const page = list.slice(0, input.limit);
  return {
    items: page.map((t) => ({
      id: t.id, title: t.title, kind: t.kind, status: t.status, due_at: t.due_at?.toISOString() ?? null, late: t.status === "open" && t.due_at !== null && t.due_at < now,
      note: t.note, assignee: t.assignee_id ? { id: t.assignee_id, name: t.assignee_name } : null,
      contact: t.contact_id && t.display_name ? { id: t.contact_id, name: labelName(ctx, t.display_name) } : null, deal_stage: t.stage,
    })),
    total: toSafeInt(total?.n ?? "0"),
    next_cursor: list.length > input.limit ? input.cursor + input.limit : null,
    as_of: now.toISOString(),
    filters: { filter: input.filter, scope: mine ? "mine" : "all" },
  };
}

export const taskPatchSchema = z
  .object({
    status: z.enum(["open", "done", "cancelled"]).optional(),
    assignee_id: z.union([z.string(), z.null()]).optional(),
    due_at: z.union([z.string().datetime({ offset: true }), z.null()]).optional(),
    note: z.union([z.string().max(1000), z.null()]).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: "tidak ada perubahan" });

async function visibleTask(ctx: AuthContext, storeUuid: string, id: string) {
  const { assignedOnly } = requireContactScope(ctx);
  const t = await maybeOne<{ id: string; status: string; assignee_id: string | null; owner_id: string | null }>(
    db(),
    "select t.id, t.status, t.assignee_id, c.owner_id from tasks t left join contacts c on c.id = t.contact_id where t.id = $1 and t.store_id = $2",
    [id, storeUuid],
  );
  if (!t || (assignedOnly && t.assignee_id !== ctx.user.id && t.owner_id !== ctx.user.id)) throw new CrmError(404, "NOT_FOUND", "Tugas tidak ditemukan.");
  return t;
}

async function checkAssignee(storeUuid: string, assigneeId: string | null | undefined): Promise<void> {
  if (assigneeId === null || assigneeId === undefined) return;
  if (!isUuid(assigneeId)) throw new CrmError(422, "VALIDATION", "assignee_id harus berupa ID pengguna.");
  const ok = await maybeOne<{ ok: number }>(db(), "select 1 as ok from access_grants where store_id = $1 and user_id = $2 limit 1", [storeUuid, assigneeId]);
  if (!ok) throw new CrmError(422, "ASSIGNEE_NO_ACCESS", "PIC tidak punya akses ke toko ini.");
}

export async function patchTask(ctx: AuthContext, rawId: string, input: z.output<typeof taskPatchSchema>) {
  if (!ctx.storeUuid) return demo.patchTask(rawId, input);
  const storeUuid = requireStoreUuid(ctx);
  const id = parseId(rawId, "Tugas");
  await visibleTask(ctx, storeUuid, id);
  await checkAssignee(storeUuid, input.assignee_id);
  const now = await crmNow(storeUuid);
  return withTx(async (tx) => {
    const sets: string[] = [];
    const args: unknown[] = [id, storeUuid];
    const set = (col: string, v: unknown) => {
      args.push(v);
      sets.push(`${col} = $${args.length}`);
    };
    if (input.status !== undefined) {
      set("status", input.status);
      set("completed_at", input.status === "done" ? now : null);
    }
    if (input.assignee_id !== undefined) set("assignee_id", input.assignee_id);
    if (input.due_at !== undefined) set("due_at", input.due_at);
    if (input.note !== undefined) set("note", input.note);
    const r = await maybeOne<{ id: string; status: string }>(tx, `update tasks set ${sets.join(", ")} where id = $1 and store_id = $2 returning id, status`, args);
    if (!r) throw new CrmError(404, "NOT_FOUND", "Tugas tidak ditemukan.");
    await audit(tx, { action: "task.update", entity: "task", entityId: id, storeUuid, actorId: ctx.user.id, after: { status: input.status ?? null, reassigned: input.assignee_id !== undefined } });
    await appendOutbox(tx, storeUuid, "contact", null);
    return { id: r.id, status: r.status };
  });
}

export const taskCreateSchema = z.object({
  contact_id: z.string(),
  title: z.string().trim().min(1).max(160),
  due_at: z.string().datetime({ offset: true }).optional(),
  assignee_id: z.string().optional(),
  note: z.string().max(1000).optional(),
});

export async function createTask(ctx: AuthContext, input: z.output<typeof taskCreateSchema>) {
  if (!ctx.storeUuid) return demo.createTask(ctx, input);
  const storeUuid = requireStoreUuid(ctx);
  const { assignedOnly } = requireContactScope(ctx);
  const contactId = parseId(input.contact_id, "Kontak");
  const c = await maybeOne<{ owner_id: string | null }>(db(), "select owner_id from contacts where id = $1 and store_id = $2", [contactId, storeUuid]);
  if (!c || (assignedOnly && c.owner_id !== ctx.user.id)) throw new CrmError(404, "NOT_FOUND", "Kontak tidak ditemukan.");
  await checkAssignee(storeUuid, input.assignee_id);
  return withTx(async (tx) => {
    const t = await maybeOne<{ id: string }>(
      tx,
      "insert into tasks (store_id, contact_id, assignee_id, created_by, kind, title, note, due_at) values ($1, $2, $3, $4, 'follow_up', $5, $6, $7) returning id",
      [storeUuid, contactId, input.assignee_id ?? null, ctx.user.id, input.title, input.note ?? null, input.due_at ?? null],
    );
    await audit(tx, { action: "task.create", entity: "task", entityId: t!.id, storeUuid, actorId: ctx.user.id });
    await appendOutbox(tx, storeUuid, "contact", contactId);
    return { id: t!.id };
  });
}

export const bulkSchema = z.object({ ids: z.array(z.string()).min(1).max(200), assignee_id: z.union([z.string(), z.null()]) });

/** Penugasan massal: jumlah yang berubah dan hasil per baris (PRD frontend 7). */
export async function bulkAssign(ctx: AuthContext, input: z.output<typeof bulkSchema>) {
  if (!ctx.storeUuid) return demo.bulkAssign(input);
  const storeUuid = requireStoreUuid(ctx);
  await checkAssignee(storeUuid, input.assignee_id);
  const results: { id: string; ok: boolean; error?: string }[] = [];
  for (const raw of input.ids) {
    try {
      await patchTask(ctx, raw, { assignee_id: input.assignee_id });
      results.push({ id: raw, ok: true });
    } catch (e) {
      results.push({ id: raw, ok: false, error: e instanceof CrmError ? e.code : "ERROR" });
    }
  }
  return { changed: results.filter((r) => r.ok).length, requested: input.ids.length, results };
}

// ---- Tahap manual peluang ----

export const stageSchema = z.object({
  stage: z.string(),
  reason: z.string().trim().min(3, "isi alasan perpindahan").max(200),
  loss_reason: z.string().trim().max(200).optional(),
});

export async function moveDealStage(ctx: AuthContext, rawId: string, input: z.output<typeof stageSchema>) {
  if (!ctx.storeUuid) return demo.moveDealStage(ctx, rawId, input);
  const storeUuid = requireStoreUuid(ctx);
  const { assignedOnly } = requireContactScope(ctx);
  const id = parseId(rawId, "Peluang");
  if (!ctxCan(ctx, "crm.write")) throw new CrmError(403, "FORBIDDEN", "Anda tidak memiliki akses ke data ini.");
  if (input.stage === "menang") throw new CrmError(422, "PAYMENT_PROTECTED", "Tahap menang hanya berubah lewat bukti pembayaran, tidak dapat diubah manual.");
  if (!(MANUAL_STAGES as readonly string[]).includes(input.stage)) throw new CrmError(422, "VALIDATION", "Tahap tidak dikenal.");
  if (input.stage === "hilang" && !input.loss_reason) throw new CrmError(422, "VALIDATION", "Isi alasan ditutup.");
  const now = await crmNow(storeUuid);
  return withTx(async (tx) => {
    const d = await maybeOne<{ stage: string; kind: string; owner_id: string | null }>(
      tx,
      "select d.stage, d.kind, c.owner_id from deals d join contacts c on c.id = d.contact_id where d.id = $1 and d.store_id = $2 for update of d",
      [id, storeUuid],
    );
    if (!d || (assignedOnly && d.owner_id !== ctx.user.id)) throw new CrmError(404, "NOT_FOUND", "Peluang tidak ditemukan.");
    if (d.stage === "menang") throw new CrmError(409, "PAYMENT_PROTECTED", "Peluang sudah menang berdasarkan bukti pembayaran dan tidak dapat dipindahkan.");
    if (d.stage === input.stage) return { stage: d.stage, changed: false };
    if (!stageAllowed(d.kind, input.stage)) throw new CrmError(422, "STAGE_NOT_ALLOWED", "Tahap ini tidak berlaku untuk jenis peluang tersebut.");
    const lost = input.stage === "hilang";
    const closing = lost || input.stage === "selesai";
    await tx.query("update deals set stage = $2, closed_at = $3, loss_reason = $4 where id = $1", [id, input.stage, closing ? now : null, lost ? input.loss_reason : null]);
    await tx.query(
      "insert into stage_history (store_id, deal_id, actor_id, source, previous_stage, next_stage, changed_at, reason) values ($1, $2, $3, 'manual', $4, $5, $6, $7)",
      [storeUuid, id, ctx.user.id, d.stage, input.stage, now, input.reason],
    );
    await audit(tx, { action: "deal.stage", entity: "deal", entityId: id, storeUuid, actorId: ctx.user.id, reason: input.reason, before: { stage: d.stage }, after: { stage: input.stage } });
    if (d.kind === "after_sales" && closing) await cancelDealWork(tx, storeUuid, id, now);
    await appendOutbox(tx, storeUuid, "contact", id);
    return { stage: input.stage, changed: true };
  });
}
