import { requirePermission } from "@/server/auth";
import { getTargets } from "@/server/targets";

export async function GET() {
  const a = await requirePermission("targets.read");
  if (!a.ok) return a.response;
  return getTargets(a.ctx);
}
