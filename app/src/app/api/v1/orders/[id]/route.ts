import { requirePermission } from "@/server/auth";
import { getOrder } from "@/server/orders";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const a = await requirePermission("orders.read");
  if (!a.ok) return a.response;
  return getOrder(a.ctx, (await params).id);
}
