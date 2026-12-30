// Layanan broadcast: draf → segmen → deduplikasi → pengecualian → pratinjau → persetujuan pemilik → jadwal → evaluasi ulang per
// penerima (di pengendali). Ditulis sekali di atas WoowaStore sehingga perilaku demo dan PostgreSQL identik.
import { z } from "zod";
import { broadcastDedupKey, buildAudience, countsBalance } from "@/domain/woowa/audience";
import { maskPhone, normalizePhoneId } from "@/domain/woowa/phone";
import { findWoowaTemplate, linkBindingsOf, previewCases, WOOWA_TEMPLATES } from "@/domain/woowa/templates";
import { BROADCAST_MODES, EXCLUSION_LABEL, isMarketing, type BroadcastStatus } from "@/domain/woowa/types";
import { CrmError } from "@/server/crm/common";
import { checkMessageStatus, dispatchDue, reconcileUnknown, syncBroadcast, type DispatchDeps } from "./controller";
import { phoneDestKey } from "./identity";
import { linkAllowed } from "./locked";
import type { Broadcast, NewMessage, SegmentSpec } from "./model";

export interface Actor {
  id: string;
  can(perm: "broadcasts.write" | "broadcasts.approve" | "broadcasts.control" | "settings.write"): boolean;
}

/** Tujuan yang boleh dipakai broadcast satu kali. Pengingat bayar, pemulihan checkout dan pascapembelian hanya untuk alur. */
const BROADCAST_PURPOSES = ["promo", "upsell", "cross_sell", "info"] as const;

const MIN = 60_000;
const need = (a: Actor, p: Parameters<Actor["can"]>[0], msg: string): void => {
  if (!a.can(p)) throw new CrmError(403, "FORBIDDEN", msg);
};

const urlSchema = z.string().trim().url().max(500).refine((u) => /^https:\/\//i.test(u), "tautan harus https");

export const segmentSchema = z.object({
  bought_product_ids: z.array(z.string().min(1).max(80)).max(20).default([]),
  target_product_id: z.string().min(1).max(80).nullable().default(null),
  paid_within_days: z.number().int().min(1).max(3650).nullable().default(null),
});

export const createSchema = z.object({
  name: z.string().trim().min(3, "nama minimal 3 karakter").max(120),
  mode: z.enum(BROADCAST_MODES).default("simulation"),
  template_key: z.string().min(1).max(80),
  template_version: z.number().int().min(1).default(1),
  segment: segmentSchema.default({ bought_product_ids: [], target_product_id: null, paid_within_days: null }),
  link_url: urlSchema.nullable().default(null),
  link_expires_at: z.string().datetime({ offset: true }).nullable().default(null),
  internal_numbers: z.array(z.string().max(30)).max(20).default([]),
  expires_at: z.string().datetime({ offset: true }).nullable().default(null),
});

/** Perubahan parsial: tanpa nilai bawaan, supaya kolom yang tidak dikirim tidak tertimpa. */
export const updateSchema = z.object({
  revision: z.number().int().min(1),
  name: createSchema.shape.name.optional(),
  mode: z.enum(BROADCAST_MODES).optional(),
  template_key: z.string().min(1).max(80).optional(),
  template_version: z.number().int().min(1).optional(),
  segment: segmentSchema.optional(),
  link_url: urlSchema.nullable().optional(),
  link_expires_at: z.string().datetime({ offset: true }).nullable().optional(),
  internal_numbers: z.array(z.string().max(30)).max(20).optional(),
  expires_at: z.string().datetime({ offset: true }).nullable().optional(),
});

/** Penyimpanan, transport dan batas kirim; jam diambil dari penyimpanan (virtual di demo/test). */
export type Svc = DispatchDeps;

function validateContent(c: { mode: string; template_key?: string; template_version?: number; link_url: string | null; internal_numbers: string[]; segment: SegmentSpec }): { numbers: string[] } {
  const t = findWoowaTemplate(c.template_key ?? "", c.template_version ?? 1);
  if (!t) throw new CrmError(422, "TEMPLATE_NOT_FOUND", "Template tidak ditemukan.");
  if (t.status !== "approved") throw new CrmError(422, "TEMPLATE_NOT_APPROVED", "Template belum disetujui untuk dikirim.");
  if (t.flowOnly || !(BROADCAST_PURPOSES as readonly string[]).includes(t.purpose)) throw new CrmError(422, "TEMPLATE_PURPOSE", "Template ini hanya untuk alur otomatis, bukan broadcast sekali kirim.");
  if (linkBindingsOf(t).length > 0 && !c.link_url) throw new CrmError(422, "LINK_REQUIRED", "Template ini membutuhkan tautan penawaran (https).");
  const numbers = c.internal_numbers.map((n) => normalizePhoneId(n));
  if (numbers.some((n) => n === null)) throw new CrmError(422, "INVALID_NUMBER", "Ada nomor uji internal yang tidak valid.");
  if (c.mode === "internal_test" && numbers.length === 0) throw new CrmError(422, "INTERNAL_NUMBERS_REQUIRED", "Mode uji internal membutuhkan daftar nomor yang disetujui.");
  if (isMarketing(t.purpose) && !c.segment.target_product_id && t.purpose !== "promo") throw new CrmError(422, "TARGET_REQUIRED", "Pilih produk tujuan penawaran.");
  return { numbers: [...new Set(numbers as string[])] };
}

/** Audiens untuk satu broadcast. Mode uji internal hanya meloloskan nomor yang disetujui. */
async function audienceOf(svc: Svc, b: Broadcast) {
  const cands = await svc.store.loadCandidates(b.segment, svc.store.now());
  return buildAudience(cands, { maxPromoPer7d: svc.limits?.maxPromoPer7d, onlyNumbers: b.mode === "internal_test" ? new Set(b.internalNumbers) : undefined });
}

const date = (s: string | null | undefined): Date | null => (s ? new Date(s) : null);

export async function createDraft(svc: Svc, actor: Actor, input: z.output<typeof createSchema>): Promise<Broadcast> {
  need(actor, "broadcasts.write", "Anda tidak dapat membuat draf broadcast.");
  const { numbers } = validateContent({ mode: input.mode, template_key: input.template_key, template_version: input.template_version, link_url: input.link_url, internal_numbers: input.internal_numbers, segment: input.segment });
  const now = svc.store.now();
  const exp = date(input.expires_at);
  if (exp && exp.getTime() <= now.getTime()) throw new CrmError(422, "VALIDATION", "Batas waktu harus di masa depan.");
  const b = await svc.store.insertBroadcast(
    {
      name: input.name, mode: input.mode, templateKey: input.template_key, templateVersion: input.template_version, segment: input.segment, linkUrl: input.link_url,
      linkExpiresAt: date(input.link_expires_at), internalNumbers: numbers, expiresAt: exp, createdBy: actor.id,
    },
    now,
  );
  await svc.store.audit("broadcast.create", b.id, actor.id, { mode: b.mode, template: `${b.templateKey}@${b.templateVersion}` }, now);
  return b;
}

async function load(svc: Svc, id: string): Promise<Broadcast> {
  const b = await svc.store.getBroadcast(id);
  if (!b) throw new CrmError(404, "NOT_FOUND", "Broadcast tidak ditemukan.");
  return b;
}

const conflict = (b: Broadcast): CrmError => new CrmError(409, "CONFLICT", "Broadcast diubah pihak lain. Muat ulang lalu ulangi.", { revision: b.revision });

export async function updateDraft(svc: Svc, actor: Actor, id: string, input: z.output<typeof updateSchema>): Promise<Broadcast> {
  need(actor, "broadcasts.write", "Anda tidak dapat mengubah draf broadcast.");
  const b = await load(svc, id);
  if (b.revision !== input.revision) throw conflict(b);
  if (b.status !== "draft" && b.status !== "approved") throw new CrmError(409, "NOT_EDITABLE", "Broadcast yang sudah dijadwalkan tidak dapat diubah. Batalkan dulu bila perlu perubahan.");
  const next = {
    mode: input.mode ?? b.mode,
    template_key: input.template_key ?? b.templateKey,
    template_version: input.template_version ?? b.templateVersion,
    segment: input.segment ?? b.segment,
    link_url: input.link_url === undefined ? b.linkUrl : input.link_url,
    internal_numbers: input.internal_numbers ?? b.internalNumbers,
  };
  const { numbers } = validateContent(next);
  const exp = input.expires_at === undefined ? b.expiresAt : date(input.expires_at);
  const linkExp = input.link_expires_at === undefined ? b.linkExpiresAt : date(input.link_expires_at);
  const contentChanged =
    next.mode !== b.mode || next.template_key !== b.templateKey || next.template_version !== b.templateVersion || JSON.stringify(next.segment) !== JSON.stringify(b.segment) ||
    next.link_url !== b.linkUrl || JSON.stringify(numbers) !== JSON.stringify(b.internalNumbers) || (exp?.getTime() ?? null) !== (b.expiresAt?.getTime() ?? null) || (linkExp?.getTime() ?? null) !== (b.linkExpiresAt?.getTime() ?? null);
  const now = svc.store.now();
  const patch: Partial<Broadcast> = {
    name: input.name ?? b.name, mode: next.mode, templateKey: next.template_key, templateVersion: next.template_version, segment: next.segment, linkUrl: next.link_url,
    linkExpiresAt: linkExp, internalNumbers: numbers, expiresAt: exp,
  };
  // Setiap perubahan isi menghasilkan versi baru yang harus disetujui ulang; daftar calon beku dibuang.
  if (contentChanged) Object.assign(patch, { version: b.version + 1, status: "draft", approvedBy: null, approvedVersion: null, approvedAt: null, audienceFrozenAt: null, audienceCounts: null });
  const saved = await svc.store.updateBroadcast(id, b.revision, patch, now);
  if (!saved) throw conflict(await load(svc, id));
  await svc.store.audit("broadcast.update", id, actor.id, { content_changed: contentChanged, version: saved.version }, now);
  return saved;
}

/** Hitung audiens sekarang dari segmen dan simpan sebagai daftar sementara (belum beku). */
export async function previewAudience(svc: Svc, actor: Actor, id: string) {
  need(actor, "broadcasts.write", "Anda tidak dapat meninjau audiens.");
  const b = await load(svc, id);
  const now = svc.store.now();
  const aud = await audienceOf(svc, b);
  if (b.status === "draft") await svc.store.replaceRecipients(id, aud);
  return { audience: aud, counts: aud.counts, balanced: countsBalance(aud.counts), as_of: now };
}

export async function approve(svc: Svc, actor: Actor, id: string, input: { revision: number; version: number }): Promise<Broadcast> {
  need(actor, "broadcasts.approve", "Hanya pemilik yang dapat menyetujui broadcast.");
  const b = await load(svc, id);
  if (b.revision !== input.revision) throw conflict(b);
  if (b.status !== "draft") throw new CrmError(409, "BAD_STATE", "Hanya draf yang dapat disetujui.");
  if (b.version !== input.version) throw new CrmError(409, "VERSION_CHANGED", "Isi berubah setelah Anda meninjau. Tinjau ulang versi terbaru.");
  if (b.mode === "production" && !svc.sendEnabled) {
    throw new CrmError(409, "SEND_DISABLED", "Mode Produksi tidak dapat disetujui: pengiriman produksi dimatikan di lingkungan ini (WOOWA_SEND_ENABLED dan CONNECTORS_ENABLED).");
  }
  validateContent({ mode: b.mode, template_key: b.templateKey, template_version: b.templateVersion, link_url: b.linkUrl, internal_numbers: b.internalNumbers, segment: b.segment });
  if (b.mode !== "simulation" && svc.transport.real && b.linkUrl && !linkAllowed(b.linkUrl)) {
    throw new CrmError(422, "LINK_DOMAIN", "Domain tautan belum diizinkan untuk kirim nyata (WOOWA_LINK_HOSTS di server).");
  }
  const now = svc.store.now();
  if (b.linkExpiresAt && b.linkExpiresAt.getTime() <= now.getTime()) throw new CrmError(422, "LINK_EXPIRED", "Tautan penawaran sudah kedaluwarsa.");
  // Bekukan calon penerima pada saat persetujuan.
  const aud = await audienceOf(svc, b);
  if (aud.counts.eligible === 0) throw new CrmError(422, "EMPTY_AUDIENCE", "Tidak ada calon penerima yang lolos penyaringan.");
  await svc.store.replaceRecipients(id, aud);
  const saved = await svc.store.updateBroadcast(id, b.revision, { status: "approved", approvedBy: actor.id, approvedVersion: b.version, approvedAt: now, audienceFrozenAt: now, audienceCounts: aud.counts }, now);
  if (!saved) throw conflict(await load(svc, id));
  await svc.store.audit("broadcast.approve", id, actor.id, { version: b.version, eligible: aud.counts.eligible, initial: aud.counts.initial }, now);
  return saved;
}

export const scheduleSchema = z.object({ revision: z.number().int().min(1), scheduled_at: z.string().datetime({ offset: true }).nullable().default(null) });

export async function schedule(svc: Svc, actor: Actor, id: string, input: z.output<typeof scheduleSchema>): Promise<{ broadcast: Broadcast; messages: number; jobs: number }> {
  need(actor, "broadcasts.approve", "Hanya pemilik yang dapat menjadwalkan broadcast.");
  const b = await load(svc, id);
  if (b.revision !== input.revision || b.status !== "approved") {
    // Klik ganda atau status berubah: tidak membuat apa pun.
    if (b.status === "scheduled" || b.status === "running") throw new CrmError(409, "ALREADY_SCHEDULED", "Broadcast ini sudah dijadwalkan.", { revision: b.revision });
    if (b.revision !== input.revision) throw conflict(b);
    throw new CrmError(409, "BAD_STATE", "Broadcast harus disetujui dulu sebelum dijadwalkan.");
  }
  if (b.approvedVersion !== b.version) throw new CrmError(409, "VERSION_CHANGED", "Isi berubah setelah persetujuan. Setujui ulang.");
  const now = svc.store.now();
  const at = date(input.scheduled_at) ?? now;
  if (at.getTime() < now.getTime() - MIN) throw new CrmError(422, "VALIDATION", "Jadwal tidak boleh di masa lalu.");
  if (b.expiresAt && b.expiresAt.getTime() <= at.getTime()) throw new CrmError(422, "VALIDATION", "Batas waktu harus setelah jadwal kirim.");
  const rows = await svc.store.listRecipients(id, { reason: "eligible", limit: 100_000 });
  const tpl = findWoowaTemplate(b.templateKey, b.templateVersion)!;
  const msgs: NewMessage[] = rows
    .filter((r) => r.e164)
    .map((r) => {
      const dest = phoneDestKey(r.e164!);
      return {
        storeId: b.storeId, source: "broadcast" as const, sourceRef: b.id, broadcastId: b.id, contactId: r.contactId, destKey: dest, purpose: tpl.purpose, mode: b.mode,
        templateKey: b.templateKey, templateVersion: b.templateVersion, dedupKey: broadcastDedupKey(b.id, dest), notBefore: at, expiresAt: b.expiresAt,
        context: b.segment.target_product_id ? { offerProductId: b.segment.target_product_id } : {},
      };
    });
  const r = await svc.store.scheduleBroadcast(id, b.revision, { status: "scheduled", scheduledAt: at }, `broadcast:${b.id}`, msgs, now);
  if (!r.ok) throw new CrmError(409, "ALREADY_SCHEDULED", "Broadcast ini sudah dijadwalkan atau diubah pihak lain.", { revision: (await load(svc, id)).revision });
  await svc.store.audit("broadcast.schedule", id, actor.id, { messages: r.inserted, at: at.toISOString() }, now);
  return { broadcast: await load(svc, id), messages: r.inserted, jobs: await svc.store.jobCount(`broadcast:${b.id}`) };
}

async function transition(svc: Svc, b: Broadcast, patch: Partial<Broadcast>, action: string, actor: Actor, detail: Record<string, unknown> = {}): Promise<Broadcast> {
  const now = svc.store.now();
  const saved = await svc.store.updateBroadcast(b.id, b.revision, patch, now);
  if (!saved) throw conflict(await load(svc, b.id));
  await svc.store.audit(action, b.id, actor.id, detail, now);
  return saved;
}

export async function pause(svc: Svc, actor: Actor, id: string): Promise<Broadcast> {
  need(actor, "broadcasts.control", "Anda tidak dapat menjeda broadcast.");
  const b = await load(svc, id);
  if (b.status !== "scheduled" && b.status !== "running") throw new CrmError(409, "BAD_STATE", "Hanya broadcast terjadwal atau berjalan yang dapat dijeda.");
  return transition(svc, b, { status: "paused", pausedFrom: b.status }, "broadcast.pause", actor);
}

export async function resume(svc: Svc, actor: Actor, id: string): Promise<Broadcast> {
  need(actor, "broadcasts.approve", "Hanya pemilik yang dapat melanjutkan broadcast.");
  const b = await load(svc, id);
  if (b.status !== "paused") throw new CrmError(409, "BAD_STATE", "Broadcast tidak sedang dijeda.");
  return transition(svc, b, { status: (b.pausedFrom ?? "scheduled") as BroadcastStatus, pausedFrom: null }, "broadcast.resume", actor);
}

export const cancelSchema = z.object({ reason: z.string().trim().min(3, "isi alasan pembatalan").max(300) });

/** Batalkan sisa antrean. Pesan yang sudah keluar tidak berubah (sudah terkirim). */
export async function cancel(svc: Svc, actor: Actor, id: string, input: z.output<typeof cancelSchema>): Promise<{ broadcast: Broadcast; cancelled: number }> {
  need(actor, "broadcasts.control", "Anda tidak dapat membatalkan broadcast.");
  const b = await load(svc, id);
  if (b.status === "cancelled" || b.status === "completed") throw new CrmError(409, "BAD_STATE", "Broadcast sudah selesai atau dibatalkan.");
  const saved = await transition(svc, b, { status: "cancelled", pausedFrom: null }, "broadcast.cancel", actor, { reason: input.reason });
  const n = await svc.store.cancelQueued({ broadcastId: id }, "OPERATOR_CANCELLED", svc.store.now());
  return { broadcast: saved, cancelled: n };
}

export const stopSchema = z.object({ reason: z.string().trim().min(3, "isi alasan henti darurat").max(300) });

/** Henti darurat seluruh pengirim: tidak ada pesan keluar dari store ini sampai prosedur pemulihan. */
export async function emergencyStop(svc: Svc, actor: Actor, input: z.output<typeof stopSchema>) {
  need(actor, "broadcasts.control", "Anda tidak dapat menghentikan pengiriman.");
  const now = svc.store.now();
  const cur = await svc.store.getSender();
  if (!cur.halted) await svc.store.setSender({ halted: true, haltedAt: now, haltedBy: actor.id, reason: input.reason });
  await svc.store.audit("woowa.emergency_stop", null, actor.id, { reason: input.reason, already: cur.halted }, now);
  return { halted: true, unresolved: await svc.store.unresolvedCount() };
}

/** `sending` yang diklaim selama ini dianggap ditinggal proses yang mati (batas waktu kirim adaptor hanya belasan detik). */
export const STALE_SENDING_MS = 10 * MIN;
const staleBefore = (now: Date): Date => new Date(now.getTime() - STALE_SENDING_MS);

/** Teks bebas pemilik masuk audit: deret digit panjang (nomor telepon) disamarkan. */
const scrub = (s: string): string => s.replace(/\+?\d[\d\s().-]{6,}\d/g, "[nomor]");

export const resolveSchema = z
  .object({
    outcome: z.enum(["sent", "not_sent"]),
    evidence: z.string().trim().max(300).default(""),
    reason: z.string().trim().min(3, "isi alasan").max(300),
  })
  .refine((v) => v.outcome !== "sent" || v.evidence.length >= 3, { message: "isi bukti pesan terkirim", path: ["evidence"] });

/** Putusan pemilik atas pesan yang hasilnya tidak diketahui. Tidak pernah mengirim ulang. */
export async function resolveMessage(svc: Svc, actor: Actor, id: string, input: z.output<typeof resolveSchema>) {
  need(actor, "broadcasts.approve", "Hanya pemilik yang dapat memutuskan status pesan.");
  const m = await svc.store.getMessage(id);
  if (!m) throw new CrmError(404, "NOT_FOUND", "Pesan tidak ditemukan.");
  const now = svc.store.now();
  const evidence = scrub(input.evidence);
  const reason = scrub(input.reason);
  const note = evidence ? `Bukti: ${evidence}. Alasan: ${reason}` : `Alasan: ${reason}`;
  if (!(await svc.store.resolveUncertain(id, input.outcome, { note, by: actor.id }, staleBefore(now), now))) {
    throw new CrmError(409, "NOT_UNCERTAIN", "Pesan ini tidak sedang menunggu putusan (sudah punya hasil, atau masih sedang dikirim).");
  }
  // Bukti dan alasan bisa memuat nama pelanggan: disimpan di pesan (ikut terhapus), bukan di audit yang tidak bisa dihapus.
  await svc.store.audit("woowa.resolve_unknown", id, actor.id, { outcome: input.outcome, has_evidence: evidence !== "", evidence_length: evidence.length, reason_length: reason.length, previous: m.status }, now);
  await syncBroadcast(svc.store, m.broadcastId);
  return { id, status: input.outcome === "sent" ? ("accepted" as const) : ("failed" as const) };
}

const STALE_QUEUE_MS = 15 * 60_000;

export const recoverSchema = z
  .object({
    reason: z.string().trim().min(3, "isi alasan pemulihan").max(300),
    confirm_payments: z.literal(true, { error: "konfirmasi verifikasi pembayaran" }),
    confirm_optouts: z.literal(true, { error: "konfirmasi verifikasi opt-out" }),
    confirm_sent: z.boolean().default(false),
    /** Lanjut walau ada pesan tidak pasti: ditandai, tidak pernah dikirim ulang. */
    accept_unknown: z.boolean().default(false),
    /** Wajib diisi bila ada antrean nyata berumur > 15 menit: kirim tetap, atau jangan (simulasi/batal). */
    stale_queue: z.enum(["send", "simulate"]).optional(),
  })
  .refine((v) => v.confirm_sent || v.accept_unknown, { message: "konfirmasi pesan terkirim sudah direkonsiliasi", path: ["confirm_sent"] });

/**
 * Prosedur pemulihan setelah henti darurat (PRD 11, 18): pemilik mengonfirmasi pembayaran, opt-out dan pesan terkirim sudah
 * diverifikasi. Server menolak bila masih ada pesan sending/unknown yang belum diputuskan, kecuali pemilik memilih
 * membiarkannya tidak pasti. Pesan yang masih antre tetap diperiksa ulang satu per satu.
 */
export async function recover(svc: Svc, actor: Actor, input: z.input<typeof recoverSchema>) {
  need(actor, "broadcasts.approve", "Hanya pemilik yang dapat membuka kembali pengiriman.");
  const cur = await svc.store.getSender();
  if (!cur.halted) throw new CrmError(409, "NOT_HALTED", "Pengiriman tidak sedang dihentikan.");
  const now = svc.store.now();
  let left = 0;
  let unresolved = await svc.store.unresolvedCount();
  if (unresolved > 0 && input.accept_unknown) {
    const { items } = await svc.store.listMessages({ status: ["sending"], limit: 1000 });
    const fresh = items.filter((m) => !m.claimedAt || m.claimedAt.getTime() > staleBefore(now).getTime()).length;
    if (fresh > 0) throw new CrmError(409, "STILL_SENDING", `${fresh} pesan masih sedang dikirim. Tunggu 10 menit lalu ulangi.`, { unresolved: fresh });
    left = await svc.store.leaveUnknown(actor.id, staleBefore(now), now);
    unresolved = await svc.store.unresolvedCount();
  }
  if (unresolved > 0) throw new CrmError(409, "UNRESOLVED_MESSAGES", `Masih ada ${unresolved} pesan yang hasilnya belum diketahui. Periksa statusnya dulu.`, { unresolved });
  const cutoff = new Date(now.getTime() - STALE_QUEUE_MS);
  let stale = await svc.store.countStaleQueue(cutoff, now);
  if (stale > 0 && !input.stale_queue) throw new CrmError(409, "STALE_QUEUE", `${stale} pesan nyata sudah antre lebih dari 15 menit. Pilih dikirim atau tidak.`, { stale });
  if (stale > 0 && input.stale_queue === "simulate") stale = await svc.store.dropStaleQueue(cutoff, now);
  await svc.store.setSender({ halted: false, haltedAt: null, haltedBy: null, reason: null });
  await svc.store.audit("woowa.recover", null, actor.id, { reason: input.reason, left_unknown: left, stale_messages: stale, stale_queue: stale > 0 ? input.stale_queue : null }, now);
  return { halted: false, left_unknown: left };
}

export interface MaskFns {
  name(name: string): string | null;
}

export async function listBroadcastSummaries(svc: Svc) {
  const list = await svc.store.listBroadcasts();
  return Promise.all(
    list.map(async (b) => ({ broadcast: b, stats: await svc.store.countByStatus({ broadcastId: b.id }) })),
  );
}

export async function messageRows(svc: Svc, id: string, f: { status?: string; limit: number; offset: number }, mask: MaskFns) {
  await load(svc, id);
  const { items, total } = await svc.store.listMessages({ broadcastId: id, status: f.status ? [f.status as never] : undefined, limit: f.limit, offset: f.offset });
  const who = await svc.store.describeContacts([...new Set(items.map((m) => m.contactId))]);
  return {
    total,
    items: items.map((m) => {
      const w = who.get(m.contactId);
      return { id: m.id, name: w ? mask.name(w.name) : null, phone: maskPhone(w?.e164), status: m.status, hold_code: m.holdCode, block_code: m.blockCode, attempts: m.attempts, not_before: m.notBefore, last_error: m.lastError, has_evidence: m.evidenceEventId !== null };
    }),
  };
}

export async function recipientSamples(svc: Svc, id: string, mask: MaskFns) {
  const out: Record<string, { name: string | null; phone: string; detail: string | null }[]> = {};
  const all = await svc.store.listRecipients(id, { limit: 100_000 });
  for (const r of all) {
    const key = r.state === "eligible" ? "eligible" : (r.reason ?? "excluded");
    const arr = (out[key] ??= []);
    if (arr.length < 3) arr.push({ name: mask.name(r.name), phone: maskPhone(r.e164), detail: r.detail });
  }
  return out;
}

export function templateOptions() {
  return WOOWA_TEMPLATES.filter((t) => !t.flowOnly && (BROADCAST_PURPOSES as readonly string[]).includes(t.purpose) && t.status === "approved").map((t) => ({
    key: t.key, version: t.version, purpose: t.purpose, title: t.title, body: t.body, needs_link: linkBindingsOf(t).length > 0, preview: previewCases(t),
  }));
}

export { checkMessageStatus, dispatchDue, reconcileUnknown, EXCLUSION_LABEL };
