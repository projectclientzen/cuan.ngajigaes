// Mengisi database "produksi kosong" dengan data minimal lewat peran dan kode yang sama seperti produksi:
// 1 akun iklan (peran web), 1 baris insight Meta lewat sinkron dan 1 order lunas Scalev beratribusi (peran worker).
import { Pool } from "pg";
import { wibDate } from "../../src/domain/metrics";
import { registerAdAccount } from "../../src/server/meta/accounts";
import { loadMetaConfig } from "../../src/server/meta/config";
import { FakeMetaSource } from "../../src/server/meta/source";
import { runDailySync } from "../../src/server/meta/sync";
import { withTx } from "../../src/server/db/tx";
import { applySnapshot } from "../../src/server/scalev/apply";
import { normalizeOrderData } from "../../src/server/scalev/payload";

async function main() {
  const url = (peran: "app" | "worker") => {
    const u = new URL(process.env.DATABASE_URL!);
    u.username = `ngajigaes_${peran}`;
    u.password = process.env[`NG_KOSONG_PW_${peran.toUpperCase()}`]!;
    return u.toString();
  };
  const app = new Pool({ connectionString: url("app"), max: 2 });
  const worker = new Pool({ connectionString: url("worker"), max: 2 });
  const now = new Date();
  const hari = wibDate(now);
  const satu = async <T>(pool: Pool, sql: string, args: unknown[] = []) => (await pool.query(sql, args)).rows[0] as T;

  const { store_id, variant } = await satu<{ store_id: string; variant: string }>(worker, "select store_id::text, external_variant_id as variant from product_map order by created_at, id limit 1");

  const identity = { accountExt: "7000000001", name: "Akun iklan uji", currency: "IDR", timezoneName: "Asia/Jakarta" };
  const conn = await satu<{ id: string }>(
    app,
    "insert into connections (store_id, provider, external_account, mode, secret_ref) values (null, 'meta', 'meta-ui', 'live', 'env:META_ACCESS_TOKEN') returning id::text",
  );
  const accountId = await registerAdAccount(app, { connectionId: conn.id, identity, storeId: store_id, startsOn: hari });
  const src = new FakeMetaSource();
  src.setIdentity(identity);
  src.putDaily(identity.accountExt, [
    { campaignExt: "9001", campaignName: "Kampanye Live", adsetExt: "9101", adsetName: "Ad set Live", adExt: "9201", adName: "Iklan Uji Live", date: hari, spend: "50000", impressions: 1000, linkClicks: 20, currency: "IDR" },
  ]);
  const sync = await runDailySync(worker, { client: src, now: () => now, config: loadMetaConfig({}), sleep: async () => undefined }, { accountId, kind: "daily" });
  if (sync.status !== "published") throw new Error(`sinkron ${sync.status}: ${sync.message}`);

  // Order lewat jalur Scalev yang sama dengan produksi: utm_content = ID iklan, cookie klik sejam sebelum order.
  const snapshot = normalizeOrderData({
    order_id: "LIVE-1", status: "confirmed", payment_status: "paid", draft_time: now.toISOString(), paid_time: now.toISOString(),
    gross_revenue: "150000.00", net_revenue: "150000.00",
    orderlines: [{ id: "1", quantity: 1, variant, variant_price: "150000.00" }],
    utm_source: "facebook", utm_medium: "paid_social", utm_content: "9201",
    metadata: { _fbc: `fb.1.${now.getTime() - 3_600_000}.klik-uji` },
  });
  await withTx((tx) => applySnapshot(tx, { storeUuid: store_id, snapshot, eventTime: now, origin: "backfill", eventId: null }), worker);
  await worker.query("update connections set status = 'connected', last_success_at = $2 where store_id = $1 and provider = 'scalev'", [store_id, now]);
  // Gambar seperti hasil sinkron katalog; spec memalsukan CDN-nya.
  await worker.query("update product_map set image_url = 'https://cdn.scalev.id/uji/sampul.svg' where store_id = $1 and external_variant_id = $2", [store_id, variant]);
  await app.end();
  await worker.end();
}

main().catch((e) => {
  console.error("isi gagal:", e instanceof Error ? e.message : e);
  process.exit(1);
});
