import { requirePermission } from "@/server/auth";
import { getFinance } from "@/server/finance/handlers";

export async function GET(req: Request) {
  const a = await requirePermission("finance.read", req);
  if (!a.ok) return a.response;
  return getFinance(a.ctx, req);
}
