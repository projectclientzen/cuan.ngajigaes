// Status Meta per toko: kesehatan sinkron dan kelengkapan harian vs rentang (PRD 18, ERD 11.3).
import { boundaryMatchesWib, computeMetaHealth, eachDay, localDate, type IsoDay, type MetaAccountSnapshot, type MetaHealth } from "@/domain/meta";
import { toWibIso } from "@/domain/metrics";
import type { AdLevel, MetaSyncInfo } from "@/types/api";
import { maybeOne, rows, type Queryable } from "../db/tx";
import { paramsHash } from "./util";

export interface MetaStatus {
  health: MetaHealth;
  sync: MetaSyncInfo;
}

interface AccRow {
  id: string;
  account_ext: string;
  currency: string;
  timezone_name: string;
  enabled: boolean;
  status: MetaAccountSnapshot["status"];
  last_complete_at: Date | null;
  last_period_complete_at: Date | null;
  last_attempt_status: MetaAccountSnapshot["lastAttemptStatus"];
  last_period_status: MetaAccountSnapshot["lastPeriodStatus"];
  open_problem: boolean;
}

/** Hash parameter yang sama dengan sync.ts untuk laporan periode per tingkat. */
export const periodParamsHash = (level: AdLevel): string => paramsHash({ level, time_increment: "all_days", filters: {} });

/**
 * Status Meta untuk satu toko. null bila toko tidak punya akun iklan (konektor belum dipasang):
 * pemanggil memakai status koneksi biasa dan tidak menahan apa pun.
 */
export async function loadMetaStatus(
  q: Queryable,
  storeUuid: string,
  range: { from: IsoDay; to: IsoDay; level: AdLevel },
  now: Date,
  staleAfterMinutes: number,
): Promise<MetaStatus | null> {
  const accs = await rows<AccRow>(
    q,
    `select a.id::text, a.account_ext, a.currency, a.timezone_name, a.enabled, a.status,
            a.last_complete_at, a.last_period_complete_at, a.last_attempt_status, a.last_period_status,
            exists (
              select 1 from ad_sync_windows w
               where w.account_id = a.id and w.report_kind = 'daily' and w.status in ('partial', 'failed')
                 and not exists (
                   select 1 from ad_sync_windows p
                    where p.account_id = a.id and p.report_kind = 'daily' and p.status = 'published'
                      and p.completed_at > w.completed_at and p.starts_on <= w.starts_on and p.ends_on >= w.ends_on)
            ) as open_problem
       from ad_accounts a
      where exists (select 1 from ad_store_links l where l.account_id = a.id and l.store_id = $1)
      order by a.account_ext`,
    [storeUuid],
  );
  if (accs.length === 0) return null;

  const snaps: MetaAccountSnapshot[] = accs.map((a) => ({
    accountExt: a.account_ext,
    currency: a.currency,
    timezoneName: a.timezone_name,
    enabled: a.enabled,
    status: a.status,
    lastCompleteAt: a.last_complete_at,
    lastPeriodCompleteAt: a.last_period_complete_at,
    lastAttemptStatus: a.last_attempt_status,
    lastPeriodStatus: a.last_period_status,
    openProblem: a.open_problem,
  }));
  const health = computeMetaHealth(snaps, now, staleAfterMinutes);

  // Kelengkapan harian: gabungan jendela harian terbit (API atau CSV disetujui) yang menutup tiap hari rentang, per akun yang digabung.
  const consolidated = accs.filter((a) => a.enabled && a.status !== "disabled" && a.currency === "IDR" && boundaryMatchesWib(a.timezone_name, now));
  const missing = new Set<IsoDay>();
  let todayPartial = false;
  for (const a of consolidated) {
    const today = localDate(a.timezone_name, now);
    const last = range.to < today ? range.to : today;
    if (range.to >= today) todayPartial = true;
    if (last < range.from) continue;
    const win = await rows<{ starts_on: string; ends_on: string }>(
      q,
      `select to_char(starts_on, 'YYYY-MM-DD') as starts_on, to_char(ends_on, 'YYYY-MM-DD') as ends_on
         from ad_sync_windows where account_id = $1 and report_kind = 'daily' and status = 'published'
          and starts_on <= $3 and ends_on >= $2`,
      [a.id, range.from, last],
    );
    for (const d of eachDay(range.from, last)) if (!win.some((w) => w.starts_on <= d && w.ends_on >= d)) missing.add(d);
  }
  const noAccount = consolidated.length === 0;

  // Rentang (reach/frequency): harus ada laporan periode terbit untuk tingkat dan rentang PERSIS ini.
  let periodOk = consolidated.length > 0;
  for (const a of consolidated) {
    const hit = await maybeOne<{ x: number }>(
      q,
      `select 1 as x from ad_sync_windows where account_id = $1 and report_kind = 'period' and status = 'published'
          and starts_on = $2 and ends_on = $3 and params_hash = $4 limit 1`,
      [a.id, range.from, range.to, periodParamsHash(range.level)],
    );
    if (!hit) periodOk = false;
  }

  const disc = await maybeOne<{ n: string }>(
    q,
    `select count(*)::text as n from ad_insight_discrepancies d
      where d.status = 'open' and exists (select 1 from ad_store_links l where l.account_id = d.account_id and l.store_id = $1)`,
    [storeUuid],
  );
  const csv = await maybeOne<{ n: string }>(
    q,
    `select count(*)::text as n from ad_sources s
      where s.status = 'active' and s.source_kind = 'csv_recovery' and s.starts_on <= $3 and s.ends_on >= $2
        and exists (select 1 from ad_store_links l where l.account_id = s.account_id and l.store_id = $1)`,
    [storeUuid, range.from, range.to],
  );

  const lastPeriod = accs.reduce<Date | null>((m, a) => (a.last_period_complete_at && (!m || a.last_period_complete_at < m) ? a.last_period_complete_at : m), null);
  const missingDays = [...missing].sort();
  const sync: MetaSyncInfo = {
    state: health.state,
    reasons: health.reasons,
    last_complete_at: health.lastCompleteAt ? toWibIso(health.lastCompleteAt) : null,
    last_period_complete_at: lastPeriod ? toWibIso(lastPeriod) : null,
    daily: { from: range.from, to: range.to, complete: !noAccount && missingDays.length === 0, missing_days: missingDays.slice(0, 31), today_partial: todayPartial },
    period: {
      level: range.level,
      from: range.from,
      to: range.to,
      complete: periodOk,
      reason: periodOk ? null : noAccount ? "NO_ACCOUNT" : "PERIOD_NOT_FETCHED",
    },
    accounts: accs.length,
    consolidated_accounts: consolidated.length,
    open_discrepancies: Number(disc?.n ?? 0),
    csv_recovery_active: Number(csv?.n ?? 0) > 0,
  };
  return { health, sync };
}

