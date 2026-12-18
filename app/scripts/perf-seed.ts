// npm run perf:seed — DB uji khusus beban (ngajigaes_perf): skema penuh + seed uji + order simulasi dalam jumlah besar.
// Bawaan 100.000 order untuk toko store-demo (PRD 18: ringkasan 100.000 order, 10 pengguna bersamaan). Idempoten:
// membuat ulang database ngajigaes_perf setiap kali. Tidak menyentuh DB lain. Bukan data nyata.
//   PERF_ORDERS=100000  PERF_DB=ngajigaes_perf
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { Client } from "pg";
import { assertSafeDatabaseUrl, redactUrl, resolveDatabaseUrl, withDatabase } from "../src/server/db/url";
import { createDatabase, dropDatabase } from "./lib/admin";
import { migrate } from "./lib/migrate";
import { SEED_USERS, seedTestData } from "./lib/seed";

export const PERF_CREDS_FILE = ".pgdata/perf-credentials.json";
export const PERF_URL_FILE = ".pgdata/perf-database-url";

async function main() {
  if (process.env.APP_MODE === "live") throw new Error("perf:seed tidak boleh dijalankan pada APP_MODE=live.");
  const base = resolveDatabaseUrl();
  if (!base) throw new Error("DATABASE_URL belum diatur. Jalankan `npm run db:up` dulu.");
  assertSafeDatabaseUrl(base);
  const name = process.env.PERF_DB ?? "ngajigaes_perf";
  if (!/^ngajigaes_perf[a-z0-9_]*$/.test(name)) throw new Error("PERF_DB harus berawalan ngajigaes_perf (pagar pengaman).");
  const total = Number(process.env.PERF_ORDERS ?? 100_000);
  if (!Number.isInteger(total) || total < 1000 || total > 2_000_000) throw new Error("PERF_ORDERS harus 1.000 sampai 2.000.000.");

  const t0 = Date.now();
  await dropDatabase(base, name);
  await createDatabase(base, name);
  const url = withDatabase(base, name);
  console.log("perf:seed ke", redactUrl(url));
  await migrate(url);
  const passwords = Object.fromEntries(SEED_USERS.map((u) => [u.login, randomBytes(12).toString("base64url")]));
  await seedTestData(url, passwords);
  mkdirSync(dirname(resolve(PERF_CREDS_FILE)), { recursive: true });
  writeFileSync(resolve(PERF_CREDS_FILE), JSON.stringify(passwords, null, 2), { mode: 0o600 });
  writeFileSync(resolve(PERF_URL_FILE), url + "\n", { mode: 0o600 });

  const c = new Client({ connectionString: url, application_name: "ngajigaes-perf-seed" });
  await c.connect();
  try {
    const have = Number((await c.query("select count(*)::int as n from orders o join stores s on s.id = o.store_id where s.code = 'store-demo'")).rows[0].n);
    const extra = Math.max(0, total - have);
    console.log(`order awal ${have}; menambah ${extra} order simulasi (PF) lewat SQL massal`);
    await c.query("BEGIN");
    await c.query("set local synchronous_commit = off");
    await c.query(
      `create temp table pf on commit drop as
         select n, gen_random_uuid() as oid, gen_random_uuid() as tid
           from generate_series(1, $1::int) n`,
      [extra],
    );
    await c.query("create index on pf (n)");
    // 30 hari data (16 Nov - 15 Des 2026 WIB), paling akhir 23.20 WIB supaya tidak melewati jam demo 23.59.
    await c.query(
      `with st as (select id from stores where code = 'store-demo'),
            pr as (select array_agg(pm.product_id order by pm.product_id) as a from product_map pm, st where pm.store_id = st.id),
            ct as (select array_agg(contacts.id order by contacts.id) as a from contacts, st where contacts.store_id = st.id),
            src as (
              select pf.n, pf.oid,
                     timestamptz '2026-11-16 00:00:00+07' + ((pf.n % 30) * interval '1 day') + (((pf.n * 37) % 83000) * interval '1 second') as ts,
                     (pf.n % 100) < 85 as paid,
                     60000 + (pf.n % 7) * 10000 as price
                from pf)
       insert into orders (id, store_id, contact_id, external_id, ordered_at, order_status, payment_status, paid_at, goods_net, invoice_total, last_event_at)
       select src.oid, st.id, ct.a[1 + (src.n % cardinality(ct.a))], 'PF' || src.n, src.ts, 'confirmed',
              case when src.paid then 'paid' else 'pending' end,
              case when src.paid then src.ts + interval '5 minutes' end, src.price, src.price, src.ts
         from src, st, ct`,
    );
    await c.query(
      `with st as (select id from stores where code = 'store-demo'),
            pr as (select array_agg(pm.product_id order by pm.product_id) as a from product_map pm, st where pm.store_id = st.id)
       insert into order_items (store_id, order_id, product_id, external_line, qty, line_net)
       select st.id, o.id, pr.a[1 + (pf.n % cardinality(pr.a))], 'L1', 1, o.goods_net
         from pf join orders o on o.id = pf.oid, st, pr`,
    );
    await c.query(
      `insert into payments (store_id, order_id, external_payment_id, amount, status, paid_at)
       select o.store_id, o.id, 'PAYPF' || pf.n, o.goods_net, 'paid', o.paid_at
         from pf join orders o on o.id = pf.oid where o.payment_status = 'paid'`,
    );
    // Atribusi: 70% order lunas punya klik berbayar ke salah satu iklan (jejak dan kredit utama), sisanya tanpa kredit.
    await c.query(
      `with st as (select id from stores where code = 'store-demo'),
            ad as (select array_agg(a.id order by a.id) as a from ads a join ad_accounts ac on ac.id = a.account_id join ad_store_links l on l.account_id = ac.id, st where l.store_id = st.id)
       insert into touches (id, store_id, order_id, ad_id, source, click_ref, evidence_kind, match_status, touched_at)
       select pf.tid, o.store_id, o.id, ad.a[1 + (pf.n % cardinality(ad.a))], 'meta_paid', 'clkpf' || pf.n, 'click_id', 'matched', o.ordered_at - interval '1 hour'
         from pf join orders o on o.id = pf.oid, ad
        where o.payment_status = 'paid' and (pf.n % 10) < 7`,
    );
    await c.query(
      `insert into credits (store_id, order_id, touch_id, kind, rule_version, basis)
       select o.store_id, o.id, pf.tid, 'primary', 'perf', 'perf'
         from pf join orders o on o.id = pf.oid where o.payment_status = 'paid' and (pf.n % 10) < 7`,
    );
    await c.query("COMMIT");
    await c.query("analyze");
    const n = (await c.query("select (select count(*) from orders)::int as orders, (select count(*) from order_items)::int as items, (select count(*) from credits)::int as credits")).rows[0];
    console.log("selesai:", n, `dalam ${((Date.now() - t0) / 1000).toFixed(1)} dtk`);
    console.log("URL perf di", PERF_URL_FILE, "dan sandi di", PERF_CREDS_FILE, "(diabaikan git).");
  } finally {
    await c.end();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
