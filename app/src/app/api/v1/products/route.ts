import { requirePermission } from "@/server/auth";
import { getProducts } from "@/server/produk/products";

export async function GET(req: Request) {
  const a = await requirePermission("products.read", req);
  if (!a.ok) return a.response;
  return getProducts(a.ctx, new URL(req.url));
}
