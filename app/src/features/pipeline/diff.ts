import type { Definition } from "@/domain/pipeline/types";

export interface DefinitionDiff {
  added: string[];
  removed: string[];
  changed: string[];
  edgesChanged: number;
  /** Perubahan jeda yang paling sering ditanyakan (mis. 60 -> 90 menit). */
  timers: string[];
}

const mins = (c: Record<string, unknown>): string | null => {
  if (c.mode === "duration") return `${c.amount} ${c.unit === "minute" ? "menit" : c.unit === "hour" ? "jam" : "hari"}`;
  if (c.mode === "clock") return `pukul ${c.at} WIB`;
  if (c.mode === "datetime") return `${String(c.at ?? "").replace("T", " ")} WIB${c.late_minutes ? `, batas terlambat ${c.late_minutes} menit` : ""}`;
  if (c.mode === "event") return "tunggu kejadian";
  return null;
};

export function diffDefinitions(base: Definition | null, next: Definition): DefinitionDiff {
  const out: DefinitionDiff = { added: [], removed: [], changed: [], edgesChanged: 0, timers: [] };
  if (!base) {
    out.added = next.steps.map((s) => s.label);
    return out;
  }
  const a = new Map(base.steps.map((s) => [s.step_key, s]));
  const b = new Map(next.steps.map((s) => [s.step_key, s]));
  for (const [k, s] of b) {
    const o = a.get(k);
    if (!o) out.added.push(s.label);
    else if (JSON.stringify(o.config) !== JSON.stringify(s.config) || o.label !== s.label) {
      out.changed.push(s.label);
      if (s.kind === "wait") {
        const x = mins(o.config);
        const y = mins(s.config);
        if (x !== y) out.timers.push(`${s.label}: ${x ?? "?"} → ${y ?? "?"}`);
      }
    }
  }
  for (const [k, s] of a) if (!b.has(k)) out.removed.push(s.label);
  const ea = new Set(base.edges.map((e) => `${e.from}:${e.port}>${e.to}`));
  const eb = new Set(next.edges.map((e) => `${e.from}:${e.port}>${e.to}`));
  out.edgesChanged = [...eb].filter((x) => !ea.has(x)).length + [...ea].filter((x) => !eb.has(x)).length;
  return out;
}
