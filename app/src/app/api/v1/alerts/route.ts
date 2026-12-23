import { json, requirePermission } from "@/server/auth";
import { buildAlertsView } from "@/server/alerts/service";

/** Status alarm aktif, riwayat dan konfigurasi (pemilik: settings.read). Tidak memuat alamat, token atau data pelanggan. */
export async function GET(req?: Request) {
  const a = await requirePermission("settings.read", req);
  if (!a.ok) return a.response;
  const peek = !!req && new URL(req.url).searchParams.has("peek");
  return json(await buildAlertsView(a.ctx, { peek }));
}
