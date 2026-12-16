import { requirePermission } from "@/server/auth";
import { getTargets } from "@/server/targets";

export async function GET(req?: Request) {
  const a = await requirePermission("targets.read", req);
  if (!a.ok) return a.response;
  return getTargets(a.ctx);
}
