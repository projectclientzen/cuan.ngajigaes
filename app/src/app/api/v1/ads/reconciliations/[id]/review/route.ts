import { requirePermission } from "@/server/auth";
import { reviewReconciliation } from "@/server/meta/rekonsiliasi-http";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const a = await requirePermission("ads.reconcile.review", req);
  if (!a.ok) return a.response;
  return reviewReconciliation(a.ctx, (await params).id, req);
}
