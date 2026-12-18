import { requirePermission } from "@/server/auth";
import { listReconciliations, postReconciliation } from "@/server/meta/rekonsiliasi-http";

export async function GET(req: Request) {
  const a = await requirePermission("ads.read", req);
  if (!a.ok) return a.response;
  return listReconciliations(a.ctx);
}

export async function POST(req: Request) {
  const a = await requirePermission("ads.reconcile", req);
  if (!a.ok) return a.response;
  return postReconciliation(a.ctx, req);
}
