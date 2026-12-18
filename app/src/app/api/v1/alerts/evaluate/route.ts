import { requirePermission } from "@/server/auth";
import { checkMutation } from "@/server/auth-http";
import { evaluateNow } from "@/server/alerts/service";

/** Evaluasi alarm sekarang, tanpa menunggu worker. */
export async function POST(req: Request) {
  const bad = checkMutation(req);
  if (bad) return bad;
  const a = await requirePermission("settings.write", req);
  if (!a.ok) return a.response;
  return evaluateNow(a.ctx);
}
