import { json, requirePermission } from "@/server/auth";
import { buildIntegrations } from "@/server/overview";

// overview.read (bukan settings.read): status per sumber sudah ada di setiap Envelope dan dipakai kotak Integrasi di sidebar.
export async function GET(req?: Request) {
  const a = await requirePermission("overview.read", req);
  if (!a.ok) return a.response;
  return json(await buildIntegrations(a.ctx));
}
