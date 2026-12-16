import { requirePermission } from "@/server/auth";
import { postExperimentAction } from "@/server/produk/experiments";

export async function POST(req: Request, { params }: { params: Promise<{ id: string; action: string }> }) {
  const a = await requirePermission("experiments.write", req);
  if (!a.ok) return a.response;
  const { id, action } = await params;
  return postExperimentAction(a.ctx, id, action, req);
}
