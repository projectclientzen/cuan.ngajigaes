// Pengaturan operasi berversi (tabel ops_settings, migrasi 0920): alerts.config, retention.policy. Tanpa baris tersimpan,
// nilai USULAN dari kode berlaku dan ditandai "menunggu keputusan pemilik". Menyimpan = pemilik memutuskan (decision=decided).
import type { ZodType } from "zod";
import type { Decision } from "@/domain/alerts";
import { maybeOne, type Queryable } from "@/server/db/tx";

export interface StoredSetting<T> {
  value: T;
  decision: Decision;
  decidedAt: Date | null;
  revision: number;
}

export interface OpsSettingsStore {
  get<T>(key: string, schema: ZodType<T>, proposed: T): Promise<StoredSetting<T>>;
  put<T>(key: string, value: T, actorId: string | null, now: Date): Promise<StoredSetting<T>>;
}

export function pgSettings(q: Queryable): OpsSettingsStore {
  return {
    async get(key, schema, proposed) {
      const r = await maybeOne<{ value: unknown; decision: Decision; decided_at: Date | null; revision: number }>(q, "select value, decision, decided_at, revision from ops_settings where key = $1", [key]);
      if (!r) return { value: proposed, decision: "proposed", decidedAt: null, revision: 0 };
      const parsed = schema.safeParse(r.value);
      // Nilai tersimpan rusak (mis. skema berubah): kembali ke usulan, jangan mati.
      return parsed.success ? { value: parsed.data, decision: r.decision, decidedAt: r.decided_at, revision: r.revision } : { value: proposed, decision: "proposed", decidedAt: null, revision: r.revision };
    },
    async put(key, value, actorId, now) {
      const r = await maybeOne<{ revision: number }>(
        q,
        `insert into ops_settings (key, value, decision, decided_by, decided_at, revision) values ($1, $2::jsonb, 'decided', $3, $4, 1)
         on conflict (key) do update set value = excluded.value, decision = 'decided', decided_by = excluded.decided_by, decided_at = excluded.decided_at, revision = ops_settings.revision + 1
         returning revision`,
        [key, JSON.stringify(value), actorId, now],
      );
      return { value, decision: "decided", decidedAt: now, revision: r!.revision };
    },
  };
}

const g = globalThis as { __ngOpsSettings?: Map<string, { value: unknown; decidedAt: Date; revision: number }> };

/** Demo: dalam memori per proses (hilang saat mulai ulang, seperti state demo lain). */
export function memorySettings(): OpsSettingsStore {
  const m = (g.__ngOpsSettings ??= new Map());
  return {
    async get(key, schema, proposed) {
      const r = m.get(key);
      const parsed = r ? schema.safeParse(r.value) : null;
      return r && parsed?.success ? { value: parsed.data, decision: "decided", decidedAt: r.decidedAt, revision: r.revision } : { value: proposed, decision: "proposed", decidedAt: null, revision: 0 };
    },
    async put(key, value, _actorId, now) {
      const revision = (m.get(key)?.revision ?? 0) + 1;
      m.set(key, { value, decidedAt: now, revision });
      return { value, decision: "decided", decidedAt: now, revision };
    },
  };
}

export function resetMemorySettings(): void {
  g.__ngOpsSettings = undefined;
}

/** Detak dan putaran terakhir tugas berkala (tabel ops_heartbeats). */
export async function recordBeat(q: Queryable, worker: "worker" | "crm" | "woowa" | "alerts" | "retention", info: Record<string, unknown> = {}, now = new Date()): Promise<void> {
  await q.query(
    "insert into ops_heartbeats (worker, beat_at, info) values ($1, $2, $3::jsonb) on conflict (worker) do update set beat_at = excluded.beat_at, info = excluded.info",
    [worker, now, JSON.stringify(info)],
  );
}

export async function lastBeat(q: Queryable, worker: string): Promise<{ at: Date; info: Record<string, unknown> } | null> {
  const r = await maybeOne<{ beat_at: Date; info: Record<string, unknown> }>(q, "select beat_at, info from ops_heartbeats where worker = $1", [worker]);
  return r ? { at: r.beat_at, info: r.info } : null;
}
