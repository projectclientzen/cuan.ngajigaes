import { z } from "zod";
import { resolvePeriod, type ResolvedPeriod } from "@/domain/metrics";
import { errorJson } from "./auth";

export const DEFAULT_FROM = "2026-12-01";
export const DEFAULT_TO = "2026-12-15";

export const unprocessable = (message: string, code = "VALIDATION"): Response => errorJson(422, code, message);

export const zodMessage = (e: z.ZodError): string =>
  e.issues.map((i) => (i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message)).join("; ");

/** Query string → objek; parameter kosong dianggap tidak ada. */
export function queryObject(sp: URLSearchParams): Record<string, string> {
  const o: Record<string, string> = {};
  for (const [k, v] of sp) if (v !== "") o[k] = v;
  return o;
}

export type Parsed<T> = { ok: true; value: T } | { ok: false; response: Response };

const periodSchema = z.object({
  from: z.string().default(DEFAULT_FROM),
  to: z.string().default(DEFAULT_TO),
  compare: z.enum(["previous", "none"]).default("previous"),
});

/** Validasi from/to/compare; default 1–15 Des 2026, compare=previous. */
export function parsePeriod(input: Record<string, unknown>): Parsed<ResolvedPeriod> {
  const r = periodSchema.safeParse(input);
  if (!r.success) return { ok: false, response: unprocessable(zodMessage(r.error)) };
  const p = resolvePeriod(r.data.from, r.data.to, r.data.compare);
  return p.ok ? { ok: true, value: p.value } : { ok: false, response: unprocessable(p.message, "INVALID_RANGE") };
}

/** Baca dan validasi body JSON. */
export async function parseBody<S extends z.ZodType>(req: Request, schema: S): Promise<Parsed<z.output<S>>> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return { ok: false, response: unprocessable("Body harus berupa JSON yang valid.", "INVALID_JSON") };
  }
  const r = schema.safeParse(raw);
  return r.success ? { ok: true, value: r.data } : { ok: false, response: unprocessable(zodMessage(r.error)) };
}
