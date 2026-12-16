import { requirePermission } from "@/server/auth";
import { getExpenses, postExpense } from "@/server/finance/handlers";

export async function GET(req: Request) {
  const a = await requirePermission("finance.read", req);
  if (!a.ok) return a.response;
  return getExpenses(a.ctx, req);
}

export async function POST(req: Request) {
  const a = await requirePermission("finance.write", req);
  if (!a.ok) return a.response;
  return postExpense(a.ctx, req);
}
