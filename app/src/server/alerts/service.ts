// Putaran alarm (Fase A2): ambil hasil pemeriksaan, rencanakan (dedup, jeda ulang, pulih), kirim lewat kanal, simpan riwayat.
// PostgreSQL: worker (job berkala `ops.alerts`) dan CLI `ops:alerts` memanggil runPgAlertCycle; satu putaran pada satu waktu
// (kunci advisory). Demo: dalam memori, kandidat dari state demo (Meta tertunda).
import type { Pool } from "pg";
import { z } from "zod";
import { alertConfigSchema, planAlerts, PROPOSED_ALERT_CONFIG, toCandidates, type AlertAction, type AlertCandidate, type AlertConfig } from "@/domain/alerts";
import { audit } from "@/server/audit";
import { ctxCan, errorJson, json, type AuthContext } from "@/server/auth";
import { demoState } from "@/server/demo-state";
import { getPool } from "@/server/db/pool";
import { withTx } from "@/server/db/tx";
import { getEnv, type Env } from "@/server/env";
import { checkBackup, runChecks, thresholdsFromEnv } from "@/server/ops/checks";
import { lastBeat, memorySettings, pgSettings, recordBeat, type OpsSettingsStore } from "@/server/ops/settings";
import { parseBody } from "@/server/params";
import { safeErrorMessage } from "@/server/scalev/errors";
import type { AlertsResponse } from "@/types/ops";
import { selectNotifier, type AlertNotifier } from "./notifier";
import { memoryAlertStore, pgAlertStore, type AlertEventRow, type AlertStore, type NewAlertEvent } from "./store";

export const ALERT_SETTING_KEY = "alerts.config";
const ALERT_LOCK = "ngajigaes:alerts";

export interface CycleResult {
  at: Date;
  firing: number;
  actions: { kind: AlertAction["kind"]; key: string; severity: AlertAction["severity"]; delivery: NewAlertEvent["delivery"] | "dry_run" }[];
}

/** Kirim aksi ke kanal dan susun baris riwayat. Kegagalan kanal dicatat (failed), tidak menggagalkan putaran. */
async function deliver(notifier: AlertNotifier, actions: AlertAction[], now: Date): Promise<NewAlertEvent[]> {
  const events: NewAlertEvent[] = [];
  for (const a of actions) {
    let delivery: NewAlertEvent["delivery"] = "suppressed";
    let error: string | null = null;
    if (!a.suppressed) {
      try {
        await notifier.send(a);
        delivery = notifier.external ? "sent" : "recorded";
      } catch (e) {
        delivery = "failed";
        error = safeErrorMessage(e).slice(0, 300);
      }
    }
    events.push({ key: a.key, kind: a.kind, area: a.area, severity: a.severity, title: a.title, detail: a.detail, channel: notifier.name, delivery, error, at: now });
  }
  return events;
}

/** Inti putaran terhadap penyimpanan apa pun. `dryRun` hanya merencanakan: tidak mengirim dan tidak menulis. */
export async function runCycle(d: { store: AlertStore; notifier: AlertNotifier; cfg: AlertConfig; candidates: AlertCandidate[]; now: Date; dryRun?: boolean }): Promise<CycleResult> {
  const states = await d.store.loadStates();
  const { actions, rows } = planAlerts(d.candidates, states, d.now, d.cfg);
  const firing = rows.filter((r) => r.state === "firing").length + states.filter((s) => s.state === "firing" && !rows.some((r) => r.key === s.key)).length;
  if (d.dryRun) return { at: d.now, firing, actions: actions.map((a) => ({ kind: a.kind, key: a.key, severity: a.severity, delivery: "dry_run" as const })) };
  const events = await deliver(d.notifier, actions, d.now);
  // Gagal kirim tidak dihitung sebagai sudah diberi tahu (notifyCount 0): dicoba lagi 15 menit kemudian.
  const failed = new Set(events.filter((e) => e.delivery === "failed").map((e) => e.key));
  for (const r of rows) if (r.state === "firing" && failed.has(r.key)) r.notifyCount = 0;
  await d.store.apply(rows, events);
  return { at: d.now, firing, actions: events.map((e) => ({ kind: e.kind, key: e.key, severity: e.severity, delivery: e.delivery })) };
}

export async function loadAlertConfig(settings: OpsSettingsStore) {
  return settings.get(ALERT_SETTING_KEY, alertConfigSchema, PROPOSED_ALERT_CONFIG);
}

const BACKUP_KEY = "umum:backup";

/**
 * Pemeriksaan untuk PostgreSQL: ops:check + umur backup. `tanpaBackup` (proses web: volume backup tidak dipasang) tidak
 * memeriksa direktori; status dari putaran worker diteruskan apa adanya agar tidak ikut dipulihkan.
 */
async function pgCandidates(client: Pick<Pool, "query">, cfg: AlertConfig, now: Date, env: Env, tanpaBackup = false): Promise<AlertCandidate[]> {
  const t = { ...thresholdsFromEnv(process.env, env.mode === "live"), heartbeatStaleMin: cfg.heartbeat_stale_minutes };
  const items = await runChecks(client, t, now);
  if (!tanpaBackup && (process.env.OPS_BACKUP_DIR || env.mode === "live")) items.push(checkBackup(process.env.OPS_BACKUP_DIR ?? null, cfg.backup_max_age_hours, now));
  const out = toCandidates(items);
  if (tanpaBackup) out.push(...(await pgAlertStore(client).loadStates()).filter((s) => s.key === BACKUP_KEY && s.state === "firing"));
  return out;
}

/**
 * Satu putaran terhadap PostgreSQL di bawah kunci advisory (worker lain yang bersamaan dilewati). Detak "alerts" dicatat
 * agar Pengaturan dapat menunjukkan kapan terakhir dievaluasi. Mengembalikan null bila putaran lain sedang berjalan.
 */
export async function runPgAlertCycle(pool: Pool = getPool(), opts: { now?: Date; env?: Env; dryRun?: boolean; notifier?: AlertNotifier; tanpaBackup?: boolean } = {}): Promise<CycleResult | null> {
  const env = opts.env ?? getEnv();
  const now = opts.now ?? new Date();
  return withTx(async (tx) => {
    const lock = await tx.query<{ ok: boolean }>("select pg_try_advisory_xact_lock(hashtextextended($1, 0)) as ok", [ALERT_LOCK]);
    if (!lock.rows[0]!.ok) return null;
    const { value: cfg } = await loadAlertConfig(pgSettings(tx));
    const candidates = await pgCandidates(tx, cfg, now, env, opts.tanpaBackup);
    const res = await runCycle({ store: pgAlertStore(tx), notifier: opts.notifier ?? selectNotifier(cfg, env), cfg, candidates, now, dryRun: opts.dryRun });
    if (!opts.dryRun) await recordBeat(tx, "alerts", { firing: res.firing, actions: res.actions.length }, now);
    return res;
  }, pool);
}

// ---------------------------------------------------------------------------------------------
// API: tampilan, konfigurasi, evaluasi manual
// ---------------------------------------------------------------------------------------------

const hasDb = (ctx: AuthContext): boolean => ctx.storeUuid !== null;

/** Demo: satu-satunya sumber alarm adalah skenario "Meta tertunda" (tombol di Pengaturan). */
async function demoCandidates(ctx: AuthContext): Promise<AlertCandidate[]> {
  const st = await demoState(ctx.storeId);
  if (!st.metaStale) return [];
  return [{ key: "meta:ad_accounts.demo", area: "meta", severity: "critical", title: "Meta terlambat atau akses gagal", detail: "laporan lengkap terakhir 95 mnt lalu (batas 60), simulasi demo" }];
}

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

const noteFor = (cfg: AlertConfig, env: Env, ready: boolean): string => {
  if (env.mode !== "live") return "Mode simulasi: alarm hanya dicatat di riwayat ini. Tidak ada email atau pesan yang dikirim.";
  if (cfg.channel === "recorder") return "Kanal luar tidak dipakai. Alarm hanya tercatat di riwayat dan pita di aplikasi.";
  return ready ? "Kanal aktif." : "Kanal luar terkunci (ALERTS_ENABLED dan CONNECTORS_ENABLED belum menyala, atau adaptor belum divalidasi). Alarm hanya tercatat di riwayat.";
};

/** `peek` (pita di semua halaman) tidak menulis: tanpa itu tiap buka halaman demo menambah riwayat alarm. */
export async function buildAlertsView(ctx: AuthContext, { peek = false } = {}): Promise<AlertsResponse> {
  const env = getEnv();
  const db = hasDb(ctx);
  const settings = db ? pgSettings(getPool()) : memorySettings();
  const store = db ? pgAlertStore(getPool()) : memoryAlertStore();
  const now = new Date();
  // Demo tidak punya worker: evaluasi saat halaman dibuka agar skenario Meta tertunda langsung terlihat (dan pulih).
  const set = await loadAlertConfig(settings);
  let evaluated: Date | null = null;
  const peeked = peek && !db ? await demoCandidates(ctx) : null;
  if (peeked) evaluated = now;
  else if (!db) {
    await runCycle({ store, notifier: selectNotifier(set.value, env), cfg: set.value, candidates: await demoCandidates(ctx), now });
    evaluated = now;
  } else evaluated = (await lastBeat(getPool(), "alerts"))?.at ?? null;
  const [states, history] = await Promise.all([store.loadStates(), store.recent(20)]);
  const notifier = selectNotifier(set.value, env);
  return {
    as_of: now.toISOString(),
    simulation: env.simulation,
    config: set.value,
    decision: set.decision,
    decided_at: iso(set.decidedAt),
    revision: set.revision,
    proposed: PROPOSED_ALERT_CONFIG,
    channel: { name: notifier.name, external: notifier.external, ready: notifier.ready(), note: noteFor(set.value, env, notifier.ready()) },
    active: peeked
      ? peeked.map((c) => ({ ...c, first_seen_at: now.toISOString(), last_seen_at: now.toISOString(), last_notified_at: null, notify_count: 0 }))
      : states
      .filter((s) => s.state === "firing")
      .sort((a, b) => (a.severity === b.severity ? a.key.localeCompare(b.key) : a.severity === "critical" ? -1 : 1))
      .map((s) => ({ key: s.key, area: s.area, severity: s.severity, title: s.title, detail: s.detail, first_seen_at: s.firstSeenAt.toISOString(), last_seen_at: s.lastSeenAt.toISOString(), last_notified_at: iso(s.lastNotifiedAt), notify_count: s.notifyCount })),
    history: history.map(toEventDto),
    last_evaluated_at: iso(evaluated),
    evaluator: db ? "worker" : "demo",
  };
}

const toEventDto = (e: AlertEventRow) => ({ id: e.id, at: e.at.toISOString(), key: e.key, kind: e.kind, area: e.area, severity: e.severity, title: e.title, detail: e.detail, channel: e.channel, delivery: e.delivery, error: e.error });

const putSchema = z.object({ config: alertConfigSchema });

/** Simpan konfigurasi = keputusan pemilik (B5). Kanal luar baru berfungsi bila ALERTS_ENABLED dan CONNECTORS_ENABLED menyala di live. */
export async function putAlertConfig(ctx: AuthContext, req: Request): Promise<Response> {
  if (!ctxCan(ctx, "settings.write")) return errorJson(403, "FORBIDDEN", "Anda tidak memiliki akses ke data ini.");
  const body = await parseBody(req, putSchema);
  if (!body.ok) return body.response;
  const now = new Date();
  if (hasDb(ctx)) {
    await withTx(async (tx) => {
      const before = await loadAlertConfig(pgSettings(tx));
      const saved = await pgSettings(tx).put(ALERT_SETTING_KEY, body.value.config, ctx.user.id, now);
      await audit(tx, { action: "alerts.config", entity: "ops_settings", entityId: ALERT_SETTING_KEY, storeUuid: ctx.storeUuid, actorId: ctx.user.id, before: { channel: before.value.channel, decision: before.decision }, after: { channel: saved.value.channel, min_severity: saved.value.min_severity, revision: saved.revision } });
    });
  } else await memorySettings().put(ALERT_SETTING_KEY, body.value.config, null, now);
  return json(await buildAlertsView(ctx));
}

/** Evaluasi sekarang (tanpa menunggu worker). Berguna di staging dan sebagai bukti; tetap lewat kanal yang dipilih. */
export async function evaluateNow(ctx: AuthContext): Promise<Response> {
  if (!ctxCan(ctx, "settings.write")) return errorJson(403, "FORBIDDEN", "Anda tidak memiliki akses ke data ini.");
  if (hasDb(ctx)) {
    const res = await runPgAlertCycle(getPool(), { tanpaBackup: true });
    if (res === null) return errorJson(409, "BUSY", "Evaluasi lain sedang berjalan. Coba lagi sebentar.");
  }
  return json(await buildAlertsView(ctx));
}
