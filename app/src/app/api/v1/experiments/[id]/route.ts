import { requirePermission } from "@/server/auth";
import { getExperiment, patchExperiment } from "@/server/produk/experiments";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const a = await requirePermission("experiments.read", req);
  if (!a.ok) return a.response;
  return getExperiment(a.ctx, (await params).id);
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const a = await requirePermission("experiments.write", req);
  if (!a.ok) return a.response;
  return patchExperiment(a.ctx, (await params).id, req);
}
