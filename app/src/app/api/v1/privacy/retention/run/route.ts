import { requirePermission } from "@/server/auth";
import { checkMutation } from "@/server/auth-http";
import { runRetentionNow } from "@/server/privacy/api";

export async function POST(req: Request) {
  const bad = checkMutation(req);
  if (bad) return bad;
  const a = await requirePermission("privacy.manage", req);
  if (!a.ok) return a.response;
  return runRetentionNow(a.ctx, req);
}
