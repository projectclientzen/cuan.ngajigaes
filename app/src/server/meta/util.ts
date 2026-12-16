import { createHash } from "node:crypto";

/** JSON kanonis (kunci terurut) untuk hash parameter. Tidak boleh memuat kredensial atau kursor. */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(",")}}`;
}

export const paramsHash = (v: unknown): string => createHash("sha256").update(canonicalJson(v)).digest("hex");

export const NO_FILTER_HASH = paramsHash({ filters: {} });
