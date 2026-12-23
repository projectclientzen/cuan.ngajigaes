import { json, requirePermission } from "@/server/auth";
import { buildAlertsView } from "@/server/alerts/service";

/** Status alarm aktif, riwayat dan konfigurasi (pemilik: settings.read). Tidak memuat alamat, token atau data pelanggan. */
export async function GET(req?: Request) {
  // peek = pita alarm, termasuk muat ulang otomatis di tab yang ditinggal: tidak memperpanjang sesi (R-45).
  const peek = !!req && new URL(req.url).searchParams.has("peek");
  const a = await requirePermission("settings.read", req, { touch: !peek });
  if (!a.ok) return a.response;
  return json(await buildAlertsView(a.ctx, { peek }));
}
