import { requirePermission } from "@/server/auth";
import { exportExperiments } from "@/server/produk/export";

export async function POST(req: Request) {
  const a = await requirePermission("export.create", req);
  if (!a.ok) return a.response;
  return exportExperiments(a.ctx, req);
}
