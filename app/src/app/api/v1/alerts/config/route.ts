import { requirePermission } from "@/server/auth";
import { checkMutation } from "@/server/auth-http";
import { putAlertConfig } from "@/server/alerts/service";

/** Simpan konfigurasi alarm = keputusan pemilik (B5). settings.write butuh MFA segar di test/live. */
export async function PUT(req: Request) {
  const bad = checkMutation(req);
  if (bad) return bad;
  const a = await requirePermission("settings.write", req);
  if (!a.ok) return a.response;
  return putAlertConfig(a.ctx, req);
}
