import { requirePermission } from "@/server/auth";
import { integrationStatus } from "@/server/integrations";

/** Status koneksi toko sesi (tanpa nilai rahasia). */
export async function GET(req: Request) {
  const a = await requirePermission("settings.read", req);
  if (!a.ok) return a.response;
  return integrationStatus(a.ctx);
}
