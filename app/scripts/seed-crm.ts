// npm run db:seed:crm — data CRM sintetis untuk APP_MODE=test, di atas `npm run db:seed:test`. Idempoten.
// Membuat bundel contoh, PIC untuk kontak dengan order belum lunas, empat alur dari templat (satu aktif) lalu
// menjalankan jam virtual dari aktivasi sampai 15 Des 2026 07.20 WIB sehingga Pantau berisi peserta nyata.
// Tidak ada pesan keluar dan tidak ada koneksi eksternal.
import { Pool } from "pg";
import { effectivePermissions } from "../src/domain/permissions";
import type { AuthContext } from "../src/server/auth";
import { UNRESTRICTED } from "../src/server/auth-grants";
import { activatePipeline, createPipeline } from "../src/server/crm/pipelines";
import { clearWorkflowCache, runTick } from "../src/server/crm/runtime";
import { closePool } from "../src/server/db/pool";
import { assertSafeDatabaseUrl, redactUrl, resolveDatabaseUrl } from "../src/server/db/url";

async function main() {
  if (process.env.APP_MODE === "live") throw new Error("Seed CRM tidak boleh dijalankan pada APP_MODE=live.");
  process.env.APP_MODE = process.env.APP_MODE ?? "test";
  const url = resolveDatabaseUrl();
  if (!url) throw new Error("DATABASE_URL belum diatur. Jalankan `npm run db:up` dulu.");
  assertSafeDatabaseUrl(url);
  process.env.DATABASE_URL = url;
  const pool = new Pool({ connectionString: url, max: 4 });
  try {
    const store = (await pool.query<{ id: string }>("select id from stores where code = 'store-demo'")).rows[0];
    const owner = (await pool.query<{ id: string }>("select id from users where login = 'owner@ngajigaes.test'")).rows[0];
    const cs = (await pool.query<{ id: string }>("select id from users where login = 'cs@ngajigaes.test'")).rows[0];
    if (!store || !owner || !cs) throw new Error("Jalankan `npm run db:seed:test` lebih dulu.");
    const prods = (await pool.query<{ product_id: string }>("select product_id from product_map where store_id = $1 order by external_variant_id::int", [store.id])).rows.map((r) => r.product_id);

    // bersihkan data CRM sebelumnya agar idempoten
    await pool.query("truncate flow_history, flow_tokens, runs, steps, flow_edges, workflows, pipelines, stage_history, tasks, deals, contact_tags, offers, crm_clock cascade");
    clearWorkflowCache();

    // Ngaji Pernikahan (kelas) mencakup Istri Prioritas Allah: pembeli kelas memiliki produk itu lewat bundel.
    await pool.query("insert into bundle_lines (bundle_id, component_id, quantity) values ($1, $2, 1) on conflict do nothing", [prods[2], prods[3]]);
    // PIC untuk kontak dengan order belum lunas
    await pool.query("update contacts c set owner_id = $2 where c.store_id = $1 and exists (select 1 from orders o where o.contact_id = c.id and o.store_id = c.store_id and o.paid_at is null)", [store.id, cs.id]);

    const ctx: AuthContext = {
      user: { id: owner.id, login: "owner", name: "Pemilik", initials: "MZ", role: "owner", roles: ["owner"] }, role: "owner", storeId: "store-demo", storeUuid: store.id,
      grants: UNRESTRICTED, permissions: effectivePermissions("owner", false), simulation: true, sessionId: null, mfaVerifiedAt: null,
    };
    const setClock = (d: Date) => pool.query("insert into crm_clock (store_id, virtual_now) values ($1, $2) on conflict (store_id) do update set virtual_now = excluded.virtual_now", [store.id, d]);

    const T_ACT = new Date("2026-12-14T00:00:00+07:00");
    const T_END = new Date("2026-12-15T07:20:00+07:00");
    await setClock(T_ACT);
    const params = { assignee_id: cs.id };
    const mk = (name: string, template: string, extra: Record<string, string> = {}) => createPipeline(ctx, { name, template, params: { ...params, ...extra } } as never);
    const pay = await mk("Pengingat pembayaran", "payment_reminder");
    await mk("Checkout terhenti", "checkout_recovery");
    await mk("Upsell paket", "upsell", { source_product_id: prods[3]!, target_product_id: prods[2]! });
    await mk("Cross-sell produk", "cross_sell", { source_product_id: prods[1]!, target_product_id: prods[4]! });
    await activatePipeline(ctx, pay.id, { revision: 1 } as never, "seed-crm");

    let started = 0;
    for (let t = T_ACT.getTime(); t <= T_END.getTime(); t += 10 * 60_000) {
      await setClock(new Date(t));
      started += (await runTick(pool, store.id, new Date(t))).started;
    }
    console.log(`Seed CRM ke ${redactUrl(url)}: 4 alur (1 aktif), jam virtual ${T_END.toISOString()}, ${started} peserta dimulai.`);
  } finally {
    await pool.end();
    await closePool();
  }
}

main().catch((e) => {
  console.error("GAGAL:", e instanceof Error ? e.message : e);
  process.exit(1);
});
