import { requirePermission } from "@/server/auth";
import { checkMutation } from "@/server/auth-http";
import { requestOrderSync, syncSchema } from "@/server/integrations";
import { parseBody } from "@/server/params";

/** Tarik ulang order Scalev (maks 90 hari) lewat worker. */
export async function POST(req: Request) {
  const bad = checkMutation(req);
  if (bad) return bad;
  const a = await requirePermission("settings.write", req);
  if (!a.ok) return a.response;
  const body = await parseBody(req, syncSchema);
  if (!body.ok) return body.response;
  return requestOrderSync(a.ctx, body.value);
}
