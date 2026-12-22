import { requirePermission } from "@/server/auth";
import { checkMutation } from "@/server/auth-http";
import { syncCatalogNow } from "@/server/produk/katalog";

/** Sinkron katalog Scalev untuk toko sesi (hanya membaca Scalev). */
export async function POST(req: Request) {
  const bad = checkMutation(req);
  if (bad) return bad;
  const a = await requirePermission("settings.write", req);
  if (!a.ok) return a.response;
  return syncCatalogNow(a.ctx);
}
