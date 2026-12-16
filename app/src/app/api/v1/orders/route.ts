import { requirePermission } from "@/server/auth";
import { queryObject } from "@/server/params";
import { listOrders } from "@/server/orders";

export async function GET(req: Request) {
  const a = await requirePermission("orders.read", req);
  if (!a.ok) return a.response;
  return listOrders(a.ctx, queryObject(new URL(req.url).searchParams));
}
