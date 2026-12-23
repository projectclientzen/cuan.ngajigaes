// Penghubung HTTP untuk retensi dan permintaan data pelanggan (A3). Pembatasan izin diperiksa di rute dan di sini lagi
// (ctxCan) agar pemanggilan langsung dari tes tidak melewati batas.
import { z } from "zod";
import { PROPOSED_RETENTION, RETENTION_KINDS, RETENTION_SPECS, retentionPolicySchema, erasureRequestSchema, type RetentionDays } from "@/domain/retention";
import { audit } from "@/server/audit";
import { ctxCan, errorJson, json, type AuthContext } from "@/server/auth";
import { CrmError } from "@/server/crm/common";
import { getPool } from "@/server/db/pool";
import { enqueue } from "@/server/db/jobs";
import { withTx } from "@/server/db/tx";
import { getEnv } from "@/server/env";
import { lastBeat, memorySettings, pgSettings, type OpsSettingsStore } from "@/server/ops/settings";
import { parseBody } from "@/server/params";
import type { DataRequestsResponse, RetentionResponse } from "@/types/ops";
import { requestDataChange, listDataRequests } from "./erase";
import { RETENTION_JOB, RETENTION_SETTING_KEY, runPgRetention } from "./retention";

const hasDb = (ctx: AuthContext) => ctx.storeUuid !== null;
const forbidden = () => errorJson(403, "FORBIDDEN", "Anda tidak memiliki akses ke data ini.");

async function settingsOf(ctx: AuthContext): Promise<{ store: OpsSettingsStore; close?: () => void }> {
  return { store: hasDb(ctx) ? pgSettings(getPool()) : memorySettings() };
}

export async function buildRetentionView(ctx: AuthContext, preview = false): Promise<RetentionResponse> {
  const { store } = await settingsOf(ctx);
  const set = await store.get(RETENTION_SETTING_KEY, retentionPolicySchema, PROPOSED_RETENTION);
  const env = getEnv();
  let counts: Record<string, number> | null = null;
  let lastAt: string | null = null;
  let lastCounts: Record<string, number> = {};
  if (hasDb(ctx)) {
    const beat = await lastBeat(getPool(), "retention");
    if (beat) {
      lastAt = beat.at.toISOString();
      lastCounts = (beat.info.counts as Record<string, number> | undefined) ?? {};
    }
    if (preview) {
      const run = await runPgRetention(getPool(), { dryRun: true, actorId: ctx.user.id });
      counts = run ? Object.fromEntries(run.results.map((r) => [r.kind, r.count])) : null;
    }
  } else if (preview) counts = Object.fromEntries(RETENTION_KINDS.map((k) => [k, 0]));
  return {
    as_of: new Date().toISOString(),
    simulation: env.simulation,
    decision: set.decision,
    decided_at: set.decidedAt?.toISOString() ?? null,
    revision: set.revision,
    items: RETENTION_KINDS.map((k) => ({
      kind: k,
      label: RETENTION_SPECS[k].label,
      what: RETENTION_SPECS[k].what,
      action: RETENTION_SPECS[k].action,
      days: set.value[k],
      proposed_days: RETENTION_SPECS[k].proposed_days,
      min_days: RETENTION_SPECS[k].min_days,
      last_run_at: lastAt,
      last_run_count: lastAt ? (lastCounts[k] ?? 0) : null,
    })),
    preview: counts,
    runner: hasDb(ctx) ? "worker" : "demo",
  };
}

const putSchema = z.object({ policy: retentionPolicySchema });

/** Simpan masa simpan = keputusan pemilik (B4). Nilai di bawah batas bawah per jenis ditolak (422). */
export async function putRetention(ctx: AuthContext, req: Request): Promise<Response> {
  if (!ctxCan(ctx, "privacy.manage")) return forbidden();
  const body = await parseBody(req, putSchema);
  if (!body.ok) return body.response;
  const now = new Date();
  if (hasDb(ctx)) {
    await withTx(async (tx) => {
      const before = await pgSettings(tx).get(RETENTION_SETTING_KEY, retentionPolicySchema, PROPOSED_RETENTION);
      const saved = await pgSettings(tx).put(RETENTION_SETTING_KEY, body.value.policy, ctx.user.id, now);
      await audit(tx, { action: "retention.policy", entity: "retention", entityId: "policy", storeUuid: ctx.storeUuid, actorId: ctx.user.id, before: { days: before.value as RetentionDays, decision: before.decision }, after: { days: body.value.policy, revision: saved.revision } });
    });
  } else await memorySettings().put(RETENTION_SETTING_KEY, body.value.policy, null, now);
  return json(await buildRetentionView(ctx));
}

const runSchema = z.object({ dry_run: z.boolean().default(true) }).strict();

/**
 * Jalankan retensi sekarang. Default dry-run; menghapus sungguhan butuh `dry_run: false` eksplisit (hanya PostgreSQL).
 * Peran web tidak boleh menghapus audit dan riwayat pesan (R-01): permintaannya diantrekan ke worker (202).
 */
export async function runRetentionNow(ctx: AuthContext, req: Request): Promise<Response> {
  if (!ctxCan(ctx, "privacy.manage")) return forbidden();
  const body = await parseBody(req, runSchema);
  if (!body.ok) return body.response;
  if (!hasDb(ctx)) return json(await buildRetentionView(ctx, true));
  if (!body.value.dry_run && !(await getPool().query<{ ya: boolean }>("select pg_has_role('ng_purge_runner', 'usage') as ya")).rows[0]!.ya) {
    await enqueue(getPool(), { ...RETENTION_JOB, dedupeKey: `ops-retention:manual:${Math.floor(Date.now() / 60_000)}`, maxAttempts: 3 });
    await audit(getPool(), { action: "retention.requested", entity: "retention", entityId: "all", storeUuid: ctx.storeUuid, actorId: ctx.user.id });
    return json(await buildRetentionView(ctx), { status: 202 });
  }
  const run = await runPgRetention(getPool(), { dryRun: body.value.dry_run, actorId: ctx.user.id });
  if (run === null) return errorJson(409, "BUSY", "Pembersihan lain sedang berjalan. Coba lagi sebentar.");
  return json(await buildRetentionView(ctx, body.value.dry_run));
}

export async function dataRequestsView(ctx: AuthContext): Promise<DataRequestsResponse> {
  return { items: await listDataRequests(ctx) };
}

export async function postDataRequest(ctx: AuthContext, req: Request): Promise<Response> {
  if (!ctxCan(ctx, "privacy.manage")) return forbidden();
  const body = await parseBody(req, erasureRequestSchema);
  if (!body.ok) return body.response;
  try {
    return json(await requestDataChange(ctx, body.value));
  } catch (e) {
    if (e instanceof CrmError) return errorJson(e.status, e.code, e.message);
    throw e;
  }
}
