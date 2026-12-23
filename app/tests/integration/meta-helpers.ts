// Bantuan tes Meta: klon DB seed, akun iklan sintetis, sumber palsu. Tanpa jaringan dan tanpa token.
import type { Pool } from "pg";
import { loadMetaConfig, type MetaConfig } from "../../src/server/meta/config";
import { registerAdAccount } from "../../src/server/meta/accounts";
import { FakeMetaSource, type MetaDailyRow } from "../../src/server/meta/source";
import type { SyncDeps } from "../../src/server/meta/sync";
import { cloneSeeded, type ScalevCtx } from "./scalev-helpers";

export type MetaCtx = ScalevCtx;
export const cloneMeta = cloneSeeded;

export const D = (s: string) => new Date(s);
let seq = 0;
export const uniqueExt = (): string => String(7_000_000_000 + (Date.now() % 1_000_000) * 100 + (seq++ % 100));

export function testConfig(over: Partial<MetaConfig> = {}): MetaConfig {
  return { ...loadMetaConfig({}), pageSize: 2, ...over };
}

export function deps(client: FakeMetaSource, nowIso: string, over: Partial<SyncDeps> = {}): SyncDeps {
  return { client, now: () => new Date(nowIso), config: testConfig(), sleep: async () => undefined, rand: () => 0, ...over };
}

export interface NewAccount {
  accountId: string;
  ext: string;
  connectionId: string;
  storeUuid: string;
}

/** Toko baru yang terisolasi (status kesehatan Meta per toko tidak tercampur antar tes). */
export async function newStore(pool: Pool): Promise<string> {
  const code = `t-${uniqueExt()}`;
  const r = await pool.query<{ id: string }>("insert into stores (code, external_id, name) values ($1, $1, $1) returning id::text", [code]);
  return r.rows[0]!.id;
}

/** Akun iklan baru pada toko baru dan koneksi simulasi baru (tidak menyentuh akun seed). */
export async function newAccount(
  pool: Pool,
  src: FakeMetaSource,
  o: { tz?: string; currency?: string; ext?: string; startsOn?: string; storeUuid?: string } = {},
): Promise<NewAccount> {
  const storeUuid = o.storeUuid ?? (await newStore(pool));
  const ext = o.ext ?? uniqueExt();
  const c = await pool.query<{ id: string }>(
    "insert into connections (store_id, provider, external_account, mode, status) values ($1, 'meta', $2, 'simulation', 'connected') returning id::text",
    [storeUuid, `sim-${ext}`],
  );
  const identity = { accountExt: ext, name: `Akun uji ${ext}`, currency: o.currency ?? "IDR", timezoneName: o.tz ?? "Asia/Jakarta" };
  src.setIdentity(identity);
  const accountId = await registerAdAccount(pool, { connectionId: c.rows[0]!.id, identity, storeId: storeUuid, startsOn: o.startsOn ?? "2026-11-01" });
  return { accountId, ext, connectionId: c.rows[0]!.id, storeUuid };
}

/** Baris harian sintetis. */
export function row(adExt: string, date: string, spend: string, over: Partial<MetaDailyRow> = {}): MetaDailyRow {
  return {
    campaignExt: over.campaignExt ?? "9001",
    campaignName: over.campaignName ?? "Kampanye Uji",
    adsetExt: over.adsetExt ?? "9101",
    adsetName: over.adsetName ?? "Ad set uji",
    adExt,
    adName: over.adName ?? `Iklan ${adExt}`,
    date,
    spend,
    impressions: over.impressions === undefined ? 1000 : over.impressions,
    linkClicks: over.linkClicks === undefined ? 20 : over.linkClicks,
    currency: over.currency ?? "IDR",
    purchases: over.purchases,
    purchaseValue: over.purchaseValue,
  };
}

export async function totalSpend(pool: Pool, accountId: string): Promise<number> {
  const r = await pool.query<{ s: string | null }>("select sum(spend)::text as s from ad_insights where account_id = $1", [accountId]);
  return Number(r.rows[0]!.s ?? 0);
}
export async function insightCount(pool: Pool, accountId: string): Promise<number> {
  const r = await pool.query<{ n: string }>("select count(*)::text as n from ad_insights where account_id = $1", [accountId]);
  return Number(r.rows[0]!.n);
}
