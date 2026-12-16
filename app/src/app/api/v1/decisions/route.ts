import { requirePermission } from "@/server/auth";
import { postDecision } from "@/server/decisions";

export async function POST(req: Request) {
  const a = await requirePermission("decisions.write", req);
  if (!a.ok) return a.response;
  return postDecision(a.ctx, req);
}
