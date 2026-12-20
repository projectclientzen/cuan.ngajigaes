// Validasi Meta Ads Insights (H01-H10) — Fase 1-5 nyata, baca saja.
// HANYA manual, tidak diimpor oleh build, worker, atau tes. Ke Meta hanya GET (HttpMetaReadClient).
// Menolak jalan kecuali APP_MODE=live dan CONNECTORS_ENABLED=true.
// Jalankan: DATABASE_URL=<url-live> APP_MODE=live CONNECTORS_ENABLED=true META_GRAPH_VERSION=v21.0 \
//   META_AD_ACCOUNT_IDS=<ID_AKUN> tsx scripts/validate-meta-live.ts
// Token dibaca dari env META_ACCESS_TOKEN (secret_ref env:META_ACCESS_TOKEN).
import { Pool } from "pg";
import { randomUUID } from "node:crypto";
import { HttpMetaReadClient } from "../src/server/meta/http-client";
import { registerAdAccount } from "../src/server/meta/accounts";
import { runDailySync, runPeriodSync, type SyncDeps } from "../src/server/meta/sync";
import { loadMetaConfig } from "../src/server/meta/config";
import { loadEnv } from "../src/server/env";

const env = loadEnv();
const pool = new Pool({ connectionString: env.databaseUrl ?? undefined, max: 3 });

const META_ACCOUNT = process.env.META_AD_ACCOUNT_IDS?.split(",").map((s) => s.trim()).filter(Boolean)[0] ?? "";
const META_VERSION = process.env.META_GRAPH_VERSION ?? "";
const STORE_ID = process.env.META_STORE_ID ?? "";

async function main() {
  console.log("== Validasi Meta Live ==");
  console.log("mode:", env.mode, "| connectors:", env.connectorsEnabled, "| version:", META_VERSION, "| account:", META_ACCOUNT);
  if (env.mode !== "live") throw new Error("APP_MODE bukan live — skrip validasi live menolak jalan.");
  if (!env.connectorsEnabled) throw new Error("CONNECTORS_ENABLED=false — konektor live terkunci.");
  if (!META_ACCOUNT) throw new Error("META_AD_ACCOUNT_IDS kosong.");

  // H01: klien live + identitas akun
  const client = new HttpMetaReadClient({
    version: META_VERSION,
    token: process.env.META_ACCESS_TOKEN ?? "",
    allowedAccounts: [META_ACCOUNT],
    enabled: true,
  });
  const ident = await client.getAccountIdentity(META_ACCOUNT);
  console.log("H01 identitas akun:", JSON.stringify({ accountExt: ident.accountExt, name: ident.name, currency: ident.currency, timezoneName: ident.timezoneName }));

  // Daftarkan akun di DB live (status pending_validation -> ok setelah sync)
  const connId = randomUUID();
  await pool.query(
    `insert into connections (id, store_id, provider, external_account, secret_ref, mode, status, capabilities)
     values ($1, $2, 'meta', $3, 'env:META_ACCESS_TOKEN', 'live', 'pending_validation', '{}'::jsonb)
     on conflict (coalesce(store_id, '00000000-0000-0000-0000-000000000000'::uuid), provider, external_account)
     do update set mode='live', secret_ref='env:META_ACCESS_TOKEN', status='pending_validation', capabilities='{}'::jsonb
     returning id::text`,
    [connId, STORE_ID || null, META_ACCOUNT],
  );
  const connRow = await pool.query<{ id: string }>(
    "select id::text from connections where provider='meta' and external_account=$1 and coalesce(store_id, '00000000-0000-0000-0000-000000000000'::uuid) = coalesce($2::uuid, '00000000-0000-0000-0000-000000000000'::uuid)",
    [META_ACCOUNT, STORE_ID || null],
  );
  const accountId = await registerAdAccount(pool, { connectionId: connRow.rows[0]!.id, identity: ident, storeId: STORE_ID || null, startsOn: "2026-11-16" });
  console.log("akun terdaftar:", accountId);

  const deps: SyncDeps = { client, now: () => new Date(), config: loadMetaConfig(), sleep: async (ms) => { await new Promise((r) => setTimeout(r, ms)); }, rand: () => 0 };

  // Fase 3: sinkron harian rentang berbelanja (bawaan: 7 hari tutup terakhir berbelanja)
  const since7 = process.env.META_SYNC_SINCE ?? "2026-05-11";
  const until7 = process.env.META_SYNC_UNTIL ?? "2026-05-17";
  const daily = await runDailySync(pool, deps, { accountId, kind: "manual", since: since7, until: until7 });
  console.log("sinkron manual 7 hari:", JSON.stringify(daily));
  // histori 30 hari sebelum rentang sinkron manual (bawaan META_BACKFILL_DAYS=30), bukan periode kosong
  const backfillDays = loadMetaConfig().backfillDays ?? 30;
  const backfillUntil = new Date(new Date(`${until7}T00:00:00Z`).getTime() - 86400000).toISOString().slice(0, 10);
  const backfillSince = new Date(new Date(`${until7}T00:00:00Z`).getTime() - backfillDays * 86400000).toISOString().slice(0, 10);
  const backfill = await runDailySync(pool, deps, { accountId, kind: "backfill", since: backfillSince, until: backfillUntil });
  console.log("sinkron backfill", backfillDays, "hari:", JSON.stringify(backfill));

  // Fase 4: period reach/frequency pada rentang H02 yang sama dengan sinkron harian
  for (const level of ["account", "campaign", "adset", "ad"] as const) {
    const p = await runPeriodSync(pool, deps, { accountId, level, since: since7, until: until7 });
    console.log("period", level, "H02:", JSON.stringify(p));
  }

  const ins = await pool.query("select count(*)::int n, count(distinct ad_id) ads from ad_insights where account_id = $1", [accountId]);
  console.log("jumlah baris ad_insights:", ins.rows[0]);

  await pool.end();
}

main().catch(async (e) => {
  console.error("VALIDASI GAGAL:", e instanceof Error ? e.message : e);
  await pool.end().catch(() => undefined);
  process.exit(1);
});
