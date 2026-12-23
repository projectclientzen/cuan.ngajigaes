// Teks pita alarm di layout. Modul terpisah tanpa zod: zod menguji eval saat dimuat dan CSP halaman melarangnya.
import type { AlertConfig, AlertSeverity } from "./alerts"; // tipe saja, hilang saat build

const MIN = 60_000;

export interface StripInput {
  active: readonly { severity: AlertSeverity; title: string }[];
  evaluator: "worker" | "demo";
  simulation: boolean;
  as_of: string;
  last_evaluated_at: string | null;
  config: Pick<AlertConfig, "eval_every_minutes">;
}

/** Teks pita, atau null bila tidak ada yang perlu diberitahukan. */
export function alarmStrip(d: StripInput): string | null {
  // Alarm dihitung worker. Bila worker mati, daftar alarm membeku; itu harus terlihat.
  if (d.evaluator === "worker") {
    if (!d.last_evaluated_at) {
      if (!d.simulation) return "Pemeriksaan alarm belum pernah berjalan. Periksa worker.";
    } else {
      const limit = Math.max(15, 3 * d.config.eval_every_minutes);
      if (Date.parse(d.as_of) - Date.parse(d.last_evaluated_at) > limit * MIN) return `Pemeriksaan alarm berhenti lebih dari ${limit} menit. Periksa worker.`;
    }
  }
  const critical = d.active.filter((a) => a.severity === "critical");
  const first = critical[0];
  if (!first) return null;
  return critical.length === 1 ? `Alarm kritis: ${first.title}.` : `${critical.length} alarm kritis: ${first.title} dan ${critical.length - 1} lainnya.`;
}
