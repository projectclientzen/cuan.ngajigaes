import { json, requirePermission } from "@/server/auth";
import { parsePeriod, queryObject } from "@/server/params";
import { buildOverview } from "@/server/overview";

export async function GET(req: Request) {
  const a = await requirePermission("overview.read", req);
  if (!a.ok) return a.response;
  const p = parsePeriod(queryObject(new URL(req.url).searchParams));
  if (!p.ok) return p.response;
  return json(await buildOverview(a.ctx, p.value));
}
