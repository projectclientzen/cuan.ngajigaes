import { reasonText } from "@/domain/pipeline/types";

export function explain(t: { state: string; outcome: string | null; wait_kind: string | null; recheck_count: number }, pipelinePaused: boolean): { code: string | null; text: string } {
  if (t.state === "done" || t.state === "cancelled" || t.state === "failed") {
    const code = t.outcome ?? (t.state === "failed" ? "FAILED" : t.state);
    return { code, text: reasonText(code) || (t.state === "failed" ? "Galat konfigurasi; diserahkan ke pemilik." : "") };
  }
  if (pipelinePaused) return { code: "PIPELINE_PAUSED", text: reasonText("PIPELINE_PAUSED") };
  if (t.state === "held") return { code: "UNKNOWN_STATUS", text: `${reasonText("UNKNOWN_STATUS")} (pemeriksaan ulang ke-${t.recheck_count}).` };
  if (t.state === "waiting") return t.wait_kind === "event" ? { code: "EVENT", text: reasonText("EVENT") } : { code: "TIMER", text: reasonText("TIMER") };
  return { code: null, text: "Sedang diproses." };
}
