import { requirePermission } from "@/server/auth";
import { exportProducts } from "@/server/produk/export";

export async function POST(req: Request) {
  const a = await requirePermission("export.create", req);
  if (!a.ok) return a.response;
  return exportProducts(a.ctx, req);
}
