import { requirePermission } from "@/server/auth";
import { putTarget } from "@/server/targets";

export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const a = await requirePermission("targets.write", req);
  if (!a.ok) return a.response;
  return putTarget(a.ctx, (await params).id, req);
}
