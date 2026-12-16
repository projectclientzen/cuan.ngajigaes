import { requirePermission } from "@/server/auth";
import { getUnmapped } from "@/server/produk/products";

export async function GET(req: Request) {
  const a = await requirePermission("products.read", req);
  if (!a.ok) return a.response;
  return getUnmapped(a.ctx);
}
