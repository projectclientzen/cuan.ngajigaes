import { requirePermission } from "@/server/auth";
import { auditCrossStoreOrderProbe } from "@/server/auth-probe";
import { getOrder } from "@/server/orders";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const a = await requirePermission("orders.read", req);
  if (!a.ok) return a.response;
  const id = (await params).id;
  const res = await getOrder(a.ctx, id);
  await auditCrossStoreOrderProbe(a.ctx, id, res.status);
  return res;
}
