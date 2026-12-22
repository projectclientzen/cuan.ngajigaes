import type { RingkasanKatalog } from "@/types/produk";
import { errorJson, json, type AuthContext } from "../auth";
import { getPool } from "../db/pool";
import { maybeOne } from "../db/tx";
import { getEnv } from "../env";
import { katalogSintetis } from "../scalev/catalog";
import { sinkronToko, type TokoKatalog } from "../scalev/catalog-sync";
import { ConnectorDisabledError, DetailUnavailableError, PayloadInvalidError, safeErrorMessage } from "../scalev/errors";

export async function syncCatalogNow(ctx: AuthContext): Promise<Response> {
  if (!ctx.storeUuid) {
    // Demo tanpa basis data: hanya ringkasan contoh, katalog demo tidak diubah.
    const n = (await katalogSintetis()).length;
    const r: RingkasanKatalog = { toko: ctx.storeId, simulasi: true, disimpan: false, varian: n, baru: n, berubah: 0, hilang: 0, tanpa_harga: 0, fisik: 0, tidak_cocok: 0, bentrok: 0 };
    return json(r);
  }
  const pool = getPool();
  const toko = (await maybeOne<TokoKatalog>(pool, "select id, code, external_id from stores where id = $1", [ctx.storeUuid]))!;
  try {
    return json(await sinkronToko(pool, toko, { env: getEnv(), terapkan: true, actorId: ctx.user.id }));
  } catch (e) {
    if (e instanceof ConnectorDisabledError) return errorJson(409, "CONNECTOR_DISABLED", e.message);
    if (e instanceof PayloadInvalidError) return errorJson(502, "CATALOG_INVALID", e.message);
    if (e instanceof DetailUnavailableError) return errorJson(502, "CATALOG_UNAVAILABLE", e.message);
    console.error("[katalog] sinkron gagal:", safeErrorMessage(e));
    return errorJson(502, "CATALOG_FAILED", "Sinkron katalog gagal. Tidak ada yang diubah; coba lagi.");
  }
}
