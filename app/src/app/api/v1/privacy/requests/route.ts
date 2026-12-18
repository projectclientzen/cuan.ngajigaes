import { json, requirePermission } from "@/server/auth";
import { checkMutation } from "@/server/auth-http";
import { dataRequestsView, postDataRequest } from "@/server/privacy/api";

/** Riwayat permintaan koreksi atau hapus data pelanggan (tanpa nilai data pribadi). */
export async function GET(req: Request) {
  const a = await requirePermission("settings.read", req);
  if (!a.ok) return a.response;
  return json(await dataRequestsView(a.ctx));
}

/** Koreksi atau hapus data pelanggan. Pemilik saja, MFA segar, alasan wajib. */
export async function POST(req: Request) {
  const bad = checkMutation(req);
  if (bad) return bad;
  const a = await requirePermission("privacy.manage", req);
  if (!a.ok) return a.response;
  return postDataRequest(a.ctx, req);
}
