import { requirePermission } from "@/server/auth";
import { getFunds } from "@/server/finance/handlers";

export async function GET(req: Request) {
  const a = await requirePermission("finance.read", req);
  if (!a.ok) return a.response;
  return getFunds(a.ctx, req);
}
