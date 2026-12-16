import { json, requirePermission } from "@/server/auth";
import { buildAdsInsights } from "@/server/ads";
import { parsePeriod, queryObject } from "@/server/params";

export async function GET(req: Request) {
  const a = await requirePermission("ads.read", req);
  if (!a.ok) return a.response;
  const p = parsePeriod(queryObject(new URL(req.url).searchParams));
  if (!p.ok) return p.response;
  return json(await buildAdsInsights(a.ctx, p.value));
}
