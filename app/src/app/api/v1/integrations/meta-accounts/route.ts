import { requirePermission } from "@/server/auth";
import { checkMutation } from "@/server/auth-http";
import { saveMetaAccount, metaAccountSchema } from "@/server/integrations";
import { parseBody } from "@/server/params";

/** Daftarkan atau ubah akun iklan Meta untuk toko sesi. */
export async function PUT(req: Request) {
  const bad = checkMutation(req);
  if (bad) return bad;
  const a = await requirePermission("settings.write", req);
  if (!a.ok) return a.response;
  const body = await parseBody(req, metaAccountSchema);
  if (!body.ok) return body.response;
  return saveMetaAccount(a.ctx, body.value);
}
