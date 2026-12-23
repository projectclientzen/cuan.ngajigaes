import { requirePermission } from "@/server/auth";
import { checkMutation } from "@/server/auth-http";
import { saveScalevConnection, scalevSchema } from "@/server/integrations";
import { parseBody } from "@/server/params";

/** Simpan koneksi Scalev toko sesi. */
export async function PUT(req: Request) {
  const bad = checkMutation(req);
  if (bad) return bad;
  const a = await requirePermission("settings.write", req);
  if (!a.ok) return a.response;
  const body = await parseBody(req, scalevSchema);
  if (!body.ok) return body.response;
  return saveScalevConnection(a.ctx, body.value);
}
