// Lapisan API internal broadcast dan WooWa: membentuk respons (tanpa nomor mentah, nama mengikuti izin) dari layanan yang sama
// untuk demo dan PostgreSQL. Izin diperiksa di rute; layanan memeriksa lagi (pertahanan berlapis).
import { z } from "zod";
import { EXCLUSION_REASONS, EXCLUSION_LABEL, BROADCAST_STATUS_LABEL, MESSAGE_STATUS_LABEL, MODE_LABEL, codeLabel, type ExclusionReason } from "@/domain/woowa/types";
import { findWoowaTemplate, previewCases } from "@/domain/woowa/templates";
import { canCheckStatus } from "@/domain/woowa/status";
import type { AuthContext } from "@/server/auth";
import { CrmError, labelName, parseId } from "@/server/crm/common";
import {
  approve, cancel, cancelSchema, createDraft, createSchema, emergencyStop, listBroadcastSummaries, messageRows, pause, previewAudience, recipientSamples, recover, recoverSchema, resume, schedule, scheduleSchema,
  stopSchema, templateOptions, updateDraft, updateSchema, type Svc,
} from "./broadcasts";
import { checkMessageStatus, dispatchDue, reconcileUnknown } from "./controller";
import type { Broadcast } from "./model";
import { actorOf, svcFor } from "./service";

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

function dto(b: Broadcast, stats: Record<string, number>) {
  const t = findWoowaTemplate(b.templateKey, b.templateVersion);
  return {
    id: b.id,
    name: b.name,
    mode: b.mode,
    mode_label: MODE_LABEL[b.mode],
    status: b.status,
    status_label: BROADCAST_STATUS_LABEL[b.status],
    version: b.version,
    revision: b.revision,
    approved_version: b.approvedVersion,
    template: { key: b.templateKey, version: b.templateVersion, title: t?.title ?? b.templateKey, purpose: t?.purpose ?? null, body: t?.body ?? "" },
    segment: b.segment,
    link_url: b.linkUrl,
    link_expires_at: iso(b.linkExpiresAt),
    internal_numbers: b.internalNumbers.length,
    created_by: b.createdBy,
    approved_by: b.approvedBy,
    approved_at: iso(b.approvedAt),
    scheduled_at: iso(b.scheduledAt),
    expires_at: iso(b.expiresAt),
    audience_frozen_at: iso(b.audienceFrozenAt),
    audience_counts: b.audienceCounts,
    stats,
    created_at: b.createdAt.toISOString(),
    updated_at: b.updatedAt.toISOString(),
  };
}

const senderDto = async (svc: Svc) => {
  const s = await svc.store.getSender();
  return { halted: s.halted, halted_at: iso(s.haltedAt), reason: s.reason, unresolved: await svc.store.unresolvedCount(), transport: svc.transport.name, transport_ready: svc.transport.ready(), send_enabled: svc.sendEnabled };
};

export async function listAll(ctx: AuthContext) {
  const svc = await svcFor(ctx);
  const [list, sender, elig] = await Promise.all([listBroadcastSummaries(svc), senderDto(svc), svc.store.contactSummary()]);
  return {
    items: list.map((x) => dto(x.broadcast, x.stats)),
    sender,
    eligibility: { contacts: elig.contacts, granted: elig.granted, not_granted: elig.contacts - elig.granted },
    as_of: svc.store.now().toISOString(),
  };
}

export async function options(ctx: AuthContext) {
  const svc = await svcFor(ctx);
  return { templates: templateOptions(), products: await svc.store.listProducts(), modes: ["simulation", "internal_test", "production"].map((m) => ({ id: m, label: MODE_LABEL[m as keyof typeof MODE_LABEL] })), sender: await senderDto(svc), as_of: svc.store.now().toISOString() };
}

export async function create(ctx: AuthContext, input: z.output<typeof createSchema>) {
  const svc = await svcFor(ctx);
  const b = await createDraft(svc, actorOf(ctx), input);
  return dto(b, {});
}

/** Draf yang pernah diperiksa menyimpan daftar sementara; angkanya dihitung dari daftar itu (belum beku). */
async function audienceBlock(svc: Svc, ctx: AuthContext, id: string, b: Broadcast) {
  const mask = { name: (n: string) => labelName(ctx, n) };
  let counts = b.audienceCounts;
  if (!counts) {
    const rows = await svc.store.listRecipients(id, { limit: 100_000 });
    if (rows.length > 0) {
      const excluded = Object.fromEntries(EXCLUSION_REASONS.map((r) => [r, 0])) as Record<ExclusionReason, number>;
      let eligible = 0;
      for (const r of rows) {
        if (r.state === "eligible") eligible++;
        else if (r.reason) excluded[r.reason]++;
      }
      counts = { initial: rows.length, eligible, excluded };
    }
  }
  return {
    counts,
    labels: Object.fromEntries(EXCLUSION_REASONS.map((r) => [r, EXCLUSION_LABEL[r]])),
    samples: counts ? await recipientSamples(svc, id, mask) : {},
  };
}

export async function detail(ctx: AuthContext, rawId: string) {
  const svc = await svcFor(ctx);
  const id = parseId(rawId, "Broadcast");
  const b = await svc.store.getBroadcast(id);
  if (!b) throw new CrmError(404, "NOT_FOUND", "Broadcast tidak ditemukan.");
  const t = findWoowaTemplate(b.templateKey, b.templateVersion);
  return {
    broadcast: dto(b, await svc.store.countByStatus({ broadcastId: id })),
    audience: await audienceBlock(svc, ctx, id, b),
    preview: t ? previewCases(t) : [],
    sender: await senderDto(svc),
    cost: { per_message: "0", total: "0", note: "WooWa Eco berlangganan bulanan; biaya per pesan Rp0 (perlu diverifikasi dengan paket aktual)." },
    as_of: svc.store.now().toISOString(),
  };
}

export async function update(ctx: AuthContext, rawId: string, input: z.output<typeof updateSchema>) {
  const svc = await svcFor(ctx);
  const b = await updateDraft(svc, actorOf(ctx), parseId(rawId, "Broadcast"), input);
  return dto(b, await svc.store.countByStatus({ broadcastId: b.id }));
}

const emptySchema = z.object({}).passthrough();
const approveSchema = z.object({ revision: z.number().int().min(1), version: z.number().int().min(1) });
export const actionBodies = { preview: emptySchema, approve: approveSchema, schedule: scheduleSchema, pause: emptySchema, resume: emptySchema, cancel: cancelSchema } as const;
export type BroadcastAction = keyof typeof actionBodies;
export const ACTION_PERM: Record<BroadcastAction, "broadcasts.write" | "broadcasts.approve" | "broadcasts.control"> = {
  preview: "broadcasts.write", approve: "broadcasts.approve", schedule: "broadcasts.approve", pause: "broadcasts.control", resume: "broadcasts.approve", cancel: "broadcasts.control",
};

export async function action(ctx: AuthContext, rawId: string, name: BroadcastAction, input: unknown) {
  const svc = await svcFor(ctx);
  const actor = actorOf(ctx);
  const id = parseId(rawId, "Broadcast");
  switch (name) {
    case "preview": {
      const p = await previewAudience(svc, actor, id);
      const b = (await svc.store.getBroadcast(id))!;
      const mask = { name: (n: string) => labelName(ctx, n) };
      return {
        counts: p.counts, balanced: p.balanced, frozen: b.audienceFrozenAt !== null, as_of: p.as_of.toISOString(),
        labels: Object.fromEntries(EXCLUSION_REASONS.map((r) => [r, EXCLUSION_LABEL[r]])),
        samples: sampleOf(p.audience.rows, mask),
      };
    }
    case "approve": {
      const i = input as z.output<typeof approveSchema>;
      const b = await approve(svc, actor, id, i);
      return { broadcast: dto(b, await svc.store.countByStatus({ broadcastId: id })) };
    }
    case "schedule": {
      const r = await schedule(svc, actor, id, input as z.output<typeof scheduleSchema>);
      return { broadcast: dto(r.broadcast, await svc.store.countByStatus({ broadcastId: id })), messages: r.messages, jobs: r.jobs };
    }
    case "pause":
      return { broadcast: dto(await pause(svc, actor, id), await svc.store.countByStatus({ broadcastId: id })) };
    case "resume":
      return { broadcast: dto(await resume(svc, actor, id), await svc.store.countByStatus({ broadcastId: id })) };
    case "cancel": {
      const r = await cancel(svc, actor, id, input as z.output<typeof cancelSchema>);
      return { broadcast: dto(r.broadcast, await svc.store.countByStatus({ broadcastId: id })), cancelled: r.cancelled };
    }
  }
}

function sampleOf(rows: { name: string; e164: string | null; state: string; reason: ExclusionReason | null; detail: string | null }[], mask: { name(n: string): string | null }) {
  const out: Record<string, { name: string | null; phone: string; detail: string | null }[]> = {};
  for (const r of rows) {
    const key = r.state === "eligible" ? "eligible" : (r.reason ?? "excluded");
    const arr = (out[key] ??= []);
    if (arr.length < 3) arr.push({ name: mask.name(r.name), phone: r.e164 ? `+${r.e164.replace(/\D/g, "").slice(0, 2)} ${r.e164.replace(/\D/g, "").slice(2, 5)}-****-${r.e164.slice(-4)}` : "—", detail: r.detail });
  }
  return out;
}

export const messagesQuery = z.object({
  status: z.enum(["queued", "sending", "accepted", "unknown", "delivered", "read", "replied", "blocked", "failed", "cancelled"]).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

export async function messages(ctx: AuthContext, rawId: string, q: z.output<typeof messagesQuery>) {
  const svc = await svcFor(ctx);
  const r = await messageRows(svc, parseId(rawId, "Broadcast"), { status: q.status, limit: q.limit, offset: q.offset }, { name: (n) => labelName(ctx, n) });
  return {
    total: r.total,
    items: r.items.map((m) => ({
      id: m.id, name: m.name, phone: m.phone, status: m.status, status_label: MESSAGE_STATUS_LABEL[m.status],
      reason: codeLabel(m.hold_code ?? m.block_code ?? m.last_error), attempts: m.attempts, not_before: m.not_before.toISOString(),
      // Bukti hanya ada bila status sampai/dibaca/dibalas berasal dari callback atau pemeriksaan status.
      evidence: m.has_evidence ? "ada" : m.status === "unknown" ? "belum ada" : m.status === "accepted" ? "Bukti sampai tidak tersedia" : null,
      can_check: canCheckStatus(m.status),
    })),
  };
}

export async function status(ctx: AuthContext) {
  return senderDto(await svcFor(ctx));
}

export async function stop(ctx: AuthContext, input: z.output<typeof stopSchema>) {
  const svc = await svcFor(ctx);
  return emergencyStop(svc, actorOf(ctx), input);
}

export async function recoverSending(ctx: AuthContext, input: z.output<typeof recoverSchema>) {
  const svc = await svcFor(ctx);
  return recover(svc, actorOf(ctx), input);
}

export async function checkMessage(ctx: AuthContext, rawId: string) {
  const svc = await svcFor(ctx);
  if (!actorOf(ctx).can("broadcasts.control")) throw new CrmError(403, "FORBIDDEN", "Anda tidak dapat memeriksa status pesan.");
  const id = parseId(rawId, "Pesan");
  const m = await svc.store.getMessage(id);
  if (!m) throw new CrmError(404, "NOT_FOUND", "Pesan tidak ditemukan.");
  const s = await checkMessageStatus(svc, id);
  return { id, status: s, status_label: s ? MESSAGE_STATUS_LABEL[s] : null };
}

export { dispatchDue, reconcileUnknown, stopSchema, recoverSchema, createSchema, updateSchema };
