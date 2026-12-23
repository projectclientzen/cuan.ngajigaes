import { defaultPeriod } from "@/domain/metrics";
import { z } from "zod";
import type { DemoMetaStaleResponse } from "@/types/api";
import { json, type AuthContext } from "./auth";
import { buildEnvelope, loadContext } from "./dataset";
import { setMetaStale } from "./demo-state";
import { parseBody } from "./params";

const schema = z.object({ stale: z.boolean() });

/** Skenario demo: Meta tertunda / pulih. Revisi naik bila nilai berubah. */
export async function postMetaStale(ctx: AuthContext, req: Request): Promise<Response> {
  const body = await parseBody(req, schema);
  if (!body.ok) return body.response;
  const { ds, st } = await loadContext(ctx);
  setMetaStale(st, body.value.stale);
  const res: DemoMetaStaleResponse = { ...buildEnvelope(ctx, ds, st, defaultPeriod()), stale: st.metaStale };
  return json(res);
}
