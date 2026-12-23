import { json, requirePermission } from "@/server/auth";
import { buildOutsideAds } from "@/server/outside-ads";
import { parsePeriod, queryObject } from "@/server/params";

export async function GET(req: Request) {
  const a = await requirePermission("ads.read", req);
  if (!a.ok) return a.response;
  const p = parsePeriod(queryObject(new URL(req.url).searchParams));
  if (!p.ok) return p.response;
  return json(await buildOutsideAds(a.ctx, p.value));
}
