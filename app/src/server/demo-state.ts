// shortcut: state in-memory per proses, hilang saat restart; pindah ke PostgreSQL di P2/P3.
// Disimpan di globalThis agar satu instans dipakai semua rute walau modul dibundel terpisah (Next dev/HMR).
import { createHash } from "node:crypto";
import type { DecisionRecord } from "@/types/api";
import type { DemoRecon } from "./meta/rekonsiliasi";
import { simStoreFor } from "@/demo/users";
import { getEnv } from "./env";
import { publishFixtureChange } from "./live";
import { getRepository } from "./repo";

export interface TargetHistoryEntry {
  revision: number;
  goal: number;
  reason: string | null;
  changed_at: string;
  changed_by: string;
}

interface IdemEntry {
  hash: string;
  status: number;
  body: unknown;
}

export interface DemoState {
  /** Penghitung revisi toko: "demo-N". Naik tiap perubahan. */
  counter: number;
  metaStale: boolean;
  target: { goal: number; revision: number; history: TargetHistoryEntry[] };
  decisions: DecisionRecord[];
  /** Rekonsiliasi Meta 7 hari (A1), hanya demo. */
  reconciliations: DemoRecon[];
  idempotency: Map<string, IdemEntry>;
}

// Satu state per kode toko: target dan keputusan toko A tidak boleh terlihat atau berubah dari toko B.
const g = globalThis as { __ngDemoState?: Map<string, Promise<DemoState>> };

async function build(storeId: string): Promise<DemoState> {
  const goal = await getRepository().getGoalBase(storeId);
  return {
    counter: 1,
    metaStale: false,
    target: {
      goal,
      revision: 1,
      history: [{ revision: 1, goal, reason: "Target awal bulan (data simulasi)", changed_at: "2026-12-01T00:00:00+07:00", changed_by: "Sistem" }],
    },
    decisions: [],
    reconciliations: [],
    idempotency: new Map(),
  };
}

/** State demo per toko (default: toko simulasi bawaan mode); menolak dipakai pada mode live. */
export function demoState(storeId: string = simStoreFor(getEnv().mode).id): Promise<DemoState> {
  if (getEnv().mode === "live") throw new Error("State demo tidak boleh dipakai pada mode live.");
  const m = (g.__ngDemoState ??= new Map());
  let p = m.get(storeId);
  if (!p) {
    p = build(storeId);
    m.set(storeId, p);
    // Kegagalan (mis. toko tak dikenal) tidak boleh tersimpan di cache.
    p.catch(() => m.delete(storeId));
  }
  return p;
}

/**
 * Mode live tidak punya state simulasi: nilai netral untuk amplop respons. Dibekukan agar tulisan yang salah arah gagal keras
 * (target, keputusan dan rekonsiliasi live disimpan di PostgreSQL).
 */
export function liveState(): DemoState {
  const beku = <T>(v: T[]): T[] => Object.freeze(v) as T[];
  return Object.freeze({
    counter: 1,
    metaStale: false,
    target: Object.freeze({ goal: 0, revision: 0, history: beku<TargetHistoryEntry>([]) }),
    decisions: beku<DecisionRecord>([]),
    reconciliations: beku<DemoRecon>([]),
    idempotency: new Map(),
  });
}

/** Untuk tes. */
export function resetDemoState(): void {
  g.__ngDemoState = undefined;
}

export const revisionLabel = (s: DemoState): string => `demo-${s.counter}`;

/** Kembalikan true bila nilai berubah (revisi naik). */
export function setMetaStale(s: DemoState, stale: boolean): boolean {
  if (s.metaStale === stale) return false;
  s.metaStale = stale;
  s.counter++;
  publishFixtureChange("source");
  return true;
}

export function updateTarget(
  s: DemoState,
  input: { goal: number; reason: string | null; revision: number; changedAt: string; changedBy: string },
): { ok: true } | { ok: false } {
  if (input.revision !== s.target.revision) return { ok: false };
  s.target.goal = input.goal;
  s.target.revision++;
  s.target.history.unshift({
    revision: s.target.revision,
    goal: input.goal,
    reason: input.reason,
    changed_at: input.changedAt,
    changed_by: input.changedBy,
  });
  s.counter++;
  publishFixtureChange("target");
  return { ok: true };
}

export function addDecision(s: DemoState, d: Omit<DecisionRecord, "id">): DecisionRecord {
  const rec: DecisionRecord = { id: "DEC-" + String(s.decisions.length + 1).padStart(3, "0"), ...d };
  s.decisions.push(rec);
  s.counter++;
  publishFixtureChange("decision");
  return rec;
}

export function latestDecision(s: DemoState, adId: string): DecisionRecord | null {
  for (let i = s.decisions.length - 1; i >= 0; i--) if (s.decisions[i]!.ad_id === adId) return s.decisions[i]!;
  return null;
}

// Idempotensi per operasi + pengguna + toko.
const IDEM_MAX = 500;

/** Simpan hasil idempotensi; entri tertua dibuang agar memori demo tidak tumbuh tanpa batas. */
export function rememberIdem(s: DemoState, key: string, entry: IdemEntry): void {
  s.idempotency.set(key, entry);
  if (s.idempotency.size > IDEM_MAX) s.idempotency.delete(s.idempotency.keys().next().value!);
}

export const idemKey = (op: string, userId: string, storeId: string, key: string): string => `${op}|${userId}|${storeId}|${key}`;
export const hashPayload = (v: unknown): string => createHash("sha256").update(JSON.stringify(v)).digest("hex");
