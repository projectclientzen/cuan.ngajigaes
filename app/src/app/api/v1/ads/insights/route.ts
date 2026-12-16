import type { AdLevel } from "@/types/api";
import { errorJson, json, requirePermission } from "@/server/auth";
import { buildAdsInsights } from "@/server/ads";
import { parsePeriod, queryObject } from "@/server/params";

export async function GET(req: Request) {
  const a = await requirePermission("ads.read", req);
  if (!a.ok) return a.response;
  const p = parsePeriod(queryObject(new URL(req.url).searchParams));
  if (!p.ok) return p.response;
  const level = new URL(req.url).searchParams.get("level") ?? "ad";
  if (!["ad", "adset", "campaign", "account"].includes(level)) return errorJson(422, "VALIDATION", "level harus ad, adset, campaign atau account.");
  return json(await buildAdsInsights(a.ctx, p.value, level as AdLevel));
}
