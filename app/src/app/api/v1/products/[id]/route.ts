import { requirePermission } from "@/server/auth";
import { getProduct, patchProduct } from "@/server/produk/products";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const a = await requirePermission("products.read", req);
  if (!a.ok) return a.response;
  return getProduct(a.ctx, (await params).id, new URL(req.url));
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const a = await requirePermission("products.write", req);
  if (!a.ok) return a.response;
  return patchProduct(a.ctx, (await params).id, req);
}
