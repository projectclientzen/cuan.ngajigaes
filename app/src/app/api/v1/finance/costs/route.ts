import { requirePermission } from "@/server/auth";
import { getCosts, postCost } from "@/server/finance/handlers";

export async function GET(req: Request) {
  const a = await requirePermission("finance.read", req);
  if (!a.ok) return a.response;
  return getCosts(a.ctx);
}

export async function POST(req: Request) {
  const a = await requirePermission("finance.write", req);
  if (!a.ok) return a.response;
  return postCost(a.ctx, req);
}
