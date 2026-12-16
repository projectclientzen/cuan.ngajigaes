import { requirePermission } from "@/server/auth";
import { postReconcile } from "@/server/meta/reconcile-http";

// Rekonsiliasi Meta Ads (H02): masukkan expected_spend dari Ads Manager, lalu pemilik meninjau matched/mismatch.
export async function POST(req: Request) {
  const a = await requirePermission("settings.write", req);
  if (!a.ok) return a.response;
  return postReconcile(a.ctx, req);
}
