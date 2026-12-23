// Konfigurasi sinkron Meta dari env (Brief Hermes bagian 3). Nilai bawaan aman: sinkron mati, tanpa token.
// Token TIDAK dibaca di sini; hanya referensi rahasia pada connections.secret_ref (lihat server/secrets.ts).
import { META_DEFAULTS } from "@/domain/meta";
import type { PurchaseValueStatus } from "@/types/api";

export interface MetaConfig {
  graphVersion: string;
  syncEnabled: boolean;
  intervalMinutes: number;
  staleAfterMinutes: number;
  backfillDays: number;
  recheckDays: number;
  /** Batas halaman per jendela dan perlindungan kursor berulang. */
  maxPages: number;
  pageSize: number;
}

const int = (v: string | undefined, d: number, min = 1, max = 3650): number => {
  const n = Number(v);
  return Number.isInteger(n) && n >= min && n <= max ? n : d;
};

export function loadMetaConfig(source: Record<string, string | undefined> = process.env): MetaConfig {
  return {
    graphVersion: source.META_GRAPH_VERSION?.trim() ?? "",
    syncEnabled: source.META_SYNC_ENABLED === "true" || source.META_SYNC_ENABLED === "1",
    intervalMinutes: int(source.META_SYNC_INTERVAL_MINUTES, META_DEFAULTS.intervalMinutes, 5, 1440),
    staleAfterMinutes: int(source.META_STALE_AFTER_MINUTES, META_DEFAULTS.staleAfterMinutes, 10, 10_080),
    backfillDays: int(source.META_BACKFILL_DAYS, META_DEFAULTS.backfillDays, 1, 365),
    recheckDays: int(source.META_RECHECK_DAYS, META_DEFAULTS.recheckDays, 1, 60),
    maxPages: 500,
    pageSize: 500,
  };
}

/** Status nilai pembelian "menurut Meta" (lapis 2 dan 3). Live tetap belum tervalidasi sampai flag dinyalakan. */
export function purchaseValueStatus(env: { simulation: boolean; metaPurchaseValueValidated: boolean }): PurchaseValueStatus {
  return env.simulation ? "simulation" : env.metaPurchaseValueValidated ? "validated" : "unvalidated";
}
