import { requirePermission } from "@/server/auth";
import { postVoidExpense } from "@/server/finance/handlers";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const a = await requirePermission("finance.write", req);
  if (!a.ok) return a.response;
  return postVoidExpense(a.ctx, (await params).id, req);
}
