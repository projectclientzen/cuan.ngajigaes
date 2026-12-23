// Mengisi database "produksi kosong" dengan data minimal lewat peran dan kode yang sama seperti produksi:
// 1 order lunas Scalev (peran worker), 1 akun iklan (peran web) dan 1 baris insight Meta lewat sinkron (peran worker).
import { Pool } from "pg";
import { wibDate } from "../../src/domain/metrics";
import { registerAdAccount } from "../../src/server/meta/accounts";
import { loadMetaConfig } from "../../src/server/meta/config";
import { FakeMetaSource } from "../../src/server/meta/source";
import { runDailySync } from "../../src/server/meta/sync";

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

  const { store_id, product_id } = await satu<{ store_id: string; product_id: string }>(worker, "select store_id::text, product_id::text from product_map order by created_at, id limit 1");
  const order = await satu<{ id: string }>(
    worker,
    `insert into orders (store_id, external_id, ordered_at, paid_at, order_status, payment_status, goods_net, invoice_total)
     values ($1, 'LIVE-1', $2, $2, 'confirmed', 'paid', 150000, 150000) returning id::text`,
    [store_id, now],
  );
  await worker.query("insert into order_items (store_id, order_id, product_id, external_line, qty, line_net) values ($1, $2, $3, '1', 1, 150000)", [store_id, order.id, product_id]);
  await worker.query("update connections set status = 'connected', last_success_at = $2 where store_id = $1 and provider = 'scalev'", [store_id, now]);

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
  await app.end();
  await worker.end();
}

main().catch((e) => {
  console.error("isi gagal:", e instanceof Error ? e.message : e);
  process.exit(1);
});
