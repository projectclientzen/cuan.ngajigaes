import { requirePermission } from "@/server/auth";
import { getAdDetail } from "@/server/ads";
import { parsePeriod, queryObject } from "@/server/params";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const a = await requirePermission("ads.read", req);
  if (!a.ok) return a.response;
  const p = parsePeriod(queryObject(new URL(req.url).searchParams));
  if (!p.ok) return p.response;
  return getAdDetail(a.ctx, (await params).id, p.value);
}
