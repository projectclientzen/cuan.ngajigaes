import { MESSAGE_TEMPLATES } from "@/domain/pipeline/messages";
import type { Rung } from "./types";

export interface MapIssue {
  code: string;
  message: string;
  rungKey: string | null;
}

/** Pemeriksaan aktivasi: produk aktif, prioritas, masa berlaku, template, sisi ganda dan siklus dalam satu tema. */
export function validateRungs(rungs: readonly Rung[], productName: (id: string) => string | null): MapIssue[] {
  const issues: MapIssue[] = [];
  const add = (code: string, rungKey: string | null, message: string) => issues.push({ code, rungKey, message });
  const active = rungs.filter((r) => r.active);
  if (active.length === 0) add("NO_ACTIVE_RUNG", null, "Tambahkan minimal satu anak tangga aktif.");
  const seen = new Set<string>();
  for (const r of active) {
    const src = productName(r.source);
    const tgt = productName(r.target);
    const label = `${src ?? "?"} → ${tgt ?? "?"}`;
    if (src === null || tgt === null) add("PRODUCT_MISSING", r.key, `${label}: produk tidak ada atau tidak aktif di toko ini.`);
    if (r.source === r.target) add("SAME_PRODUCT", r.key, `${label}: produk asal dan tujuan harus berbeda.`);
    if (!Number.isInteger(r.priority) || r.priority < 1) add("PRIORITY", r.key, `${label}: isi prioritas (1 = tertinggi).`);
    if (!Number.isInteger(r.validHours) || r.validHours <= 0) add("VALIDITY", r.key, `${label}: masa berlaku harus lebih dari 0.`);
    if (!Number.isInteger(r.delayHours) || r.delayHours < 0) add("DELAY", r.key, `${label}: jeda minimal 0.`);
    if (r.templateKey !== null && !MESSAGE_TEMPLATES.some((t) => t.key === r.templateKey && t.version === r.templateVersion && t.purpose === r.kind)) {
      add("TEMPLATE", r.key, `${label}: template pesan harus sesuai jenis ${r.kind === "upsell" ? "upsell" : "cross-sell"}.`);
    }
    const edge = `${r.source}>${r.target}`;
    if (seen.has(edge)) add("DUPLICATE", r.key, `${label}: sisi ini sudah ada di tema.`);
    seen.add(edge);
  }
  const cycle = findCycle(active);
  if (cycle) add("CYCLE", null, `Ada siklus: ${cycle.map((id) => productName(id) ?? "?").join(" → ")}. Tangga tidak boleh berputar.`);
  return issues;
}

export function findCycle(rungs: readonly Pick<Rung, "source" | "target">[]): string[] | null {
  const next = new Map<string, string[]>();
  for (const r of rungs) next.set(r.source, [...(next.get(r.source) ?? []), r.target]);
  const state = new Map<string, 1 | 2>();
  const path: string[] = [];
  const visit = (n: string): string[] | null => {
    if (state.get(n) === 2) return null;
    if (state.get(n) === 1) return [...path.slice(path.indexOf(n)), n];
    state.set(n, 1);
    path.push(n);
    for (const m of next.get(n) ?? []) {
      const c = visit(m);
      if (c) return c;
    }
    path.pop();
    state.set(n, 2);
    return null;
  };
  for (const n of next.keys()) {
    const c = visit(n);
    if (c) return c;
  }
  return null;
}
