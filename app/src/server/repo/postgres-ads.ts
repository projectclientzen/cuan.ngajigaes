// Pembaca data iklan dari PostgreSQL untuk repository (mode test). Setiap kueri dibatasi toko lewat ad_store_links.
// ID numerik iklan pada bentuk mentah = indeks urut natural ad_ext per toko (sama dengan ID pada demo.json di seed).
import { ADS_EVAL_RANGE } from "@/domain/ads";
import { boundaryMatchesWib } from "@/domain/meta";
import { dateToDay, dayToDate } from "@/domain/metrics";
import type { AdLevel } from "@/types/api";
import { rows, toSafeInt, type Queryable } from "@/server/db/tx";
import { loadMetaStatus, type MetaStatus } from "@/server/meta/health";
import type { AttrClass, PeriodMetric, RawAd, RawInsight } from "./types";

export interface AdsReaderOptions {
  db: () => Queryable;
  now: () => Date;
  staleAfterMinutes: number;
}

export interface OrderAttribution {
  byName?: boolean;
  ad: number | null;
  attr: AttrClass;
  waAssist: boolean;
  ambiguousAds: number[];
}

const NATURAL = "length(a.ad_ext), a.ad_ext";

// Akun yang digabung ke laporan WIB: IDR dan batas hari sama dengan WIB. Akun lain tetap tersimpan terpisah (ERD 11.2).
const CONSOLIDATED = "ac.enabled and ac.status <> 'disabled' and ac.currency = 'IDR'";

export function createAdsReader(o: AdsReaderOptions) {
  /** Iklan toko: akun yang terhubung; bila akun melayani lebih dari satu toko, hanya iklan dengan aturan produk toko ini. */
  async function adList(storeUuid: string) {
    const list = await rows<{ id: string; ad_ext: string; name: string; adset_ext: string; adset_name: string; campaign_ext: string; campaign_name: string; tz: string }>(
      o.db(),
      `select a.id::text, a.ad_ext, a.name, s.adset_ext, s.name as adset_name, c.campaign_ext, c.name as campaign_name, ac.timezone_name as tz
         from ads a
         join ad_sets s on s.id = a.adset_id
         join ad_campaigns c on c.id = s.campaign_id
         join ad_accounts ac on ac.id = a.account_id
        where ${CONSOLIDATED}
          and exists (select 1 from ad_store_links l where l.account_id = a.account_id and l.store_id = $1)
          and (
            (select count(distinct l2.store_id) from ad_store_links l2 where l2.account_id = a.account_id) <= 1
            or exists (select 1 from ad_product_rules r where r.ad_id = a.id and r.store_id = $1)
          )
        order by ${NATURAL}`,
      [storeUuid],
    );
    const now = o.now();
    return list.filter((x) => boundaryMatchesWib(x.tz, now));
  }

  return {
    /** UUID iklan toko menurut urutan ID API (AD-001 = indeks 0). Dipakai agar materi eksperimen punya kunci asing ke iklan. */
    async adIds(storeUuid: string): Promise<string[]> {
      return (await adList(storeUuid)).map((a) => a.id);
    },

    async ads(storeUuid: string, productIndex: ReadonlyMap<string, number>): Promise<RawAd[]> {
      const list = await adList(storeUuid);
      if (list.length === 0) return [];
      const ids = list.map((a) => a.id);
      const cur = { from: dayToDate(ADS_EVAL_RANGE.from), to: dayToDate(ADS_EVAL_RANGE.to) };
      const prev = { from: dayToDate(ADS_EVAL_RANGE.from - 15), to: dayToDate(ADS_EVAL_RANGE.from - 1) };
      const [freq, rules] = await Promise.all([
        rows<{ ad_id: string; starts_on: string; frequency: string | null }>(
          o.db(),
          `select a.id::text as ad_id, to_char(m.starts_on, 'YYYY-MM-DD') as starts_on, m.frequency::text
             from ad_period_metrics m join ads a on a.account_id = m.account_id and a.ad_ext = m.entity_ext
            where m.level = 'ad' and a.id = any($1::uuid[]) and ((m.starts_on = $2 and m.ends_on = $3) or (m.starts_on = $4 and m.ends_on = $5))`,
          [ids, cur.from, cur.to, prev.from, prev.to],
        ),
        rows<{ ad_id: string; product_id: string }>(
          o.db(),
          `select distinct on (r.ad_id) r.ad_id::text, r.product_id::text from ad_product_rules r
            where r.store_id = $1 and r.ad_id = any($2::uuid[]) order by r.ad_id, r.share desc, r.starts_on desc`,
          [storeUuid, ids],
        ),
      ]);
      const fc = new Map<string, number>();
      const fp = new Map<string, number>();
      for (const f of freq) {
        if (f.frequency === null) continue;
        (f.starts_on === cur.from ? fc : fp).set(f.ad_id, Number(f.frequency));
      }
      const prod = new Map(rules.map((r) => [r.ad_id, productIndex.get(r.product_id) ?? -1]));
      return list.map<RawAd>((a, i) => ({
        id: i,
        name: a.name,
        product: prod.get(a.id) ?? -1,
        campaign: a.campaign_name,
        audience: a.adset_name,
        // Frekuensi periode hanya sah bila diambil langsung dari sumber. Nilai 0 + freqMissing = belum diambil, bukan nol.
        frequency: fc.get(a.id) ?? 0,
        prevFreq: fp.get(a.id) ?? 0,
        ...(fc.has(a.id) && fp.has(a.id) ? {} : { freqMissing: true }),
        ext: a.ad_ext,
        adsetExt: a.adset_ext,
        campaignExt: a.campaign_ext,
      }));
    },

    async insights(storeUuid: string): Promise<RawInsight[]> {
      const list = await adList(storeUuid);
      if (list.length === 0) return [];
      const idx = new Map(list.map((a, i) => [a.id, i]));
      const r = await rows<{ ad_id: string; d: string; spend: string; impressions: string | null; link_clicks: string | null; purchases: string | null; purchase_value: string | null }>(
        o.db(),
        `select i.ad_id::text, to_char(i.report_date, 'YYYY-MM-DD') as d, i.spend::text, i.impressions::text, i.link_clicks::text, i.purchases::text, i.purchase_value::text
           from ad_insights i where i.ad_id = any($1::uuid[]) order by i.report_date, i.ad_id`,
        [list.map((a) => a.id)],
      );
      return r
        .map<RawInsight>((x) => ({
          day: dateToDay(x.d),
          date: x.d,
          ad: idx.get(x.ad_id)!,
          spend: Number(x.spend),
          // null (tidak tersedia) dipetakan ke 0 hanya pada bentuk mentah P1; status kelengkapan ada di MetaSyncInfo.
          impressions: x.impressions === null ? 0 : toSafeInt(x.impressions),
          linkClicks: x.link_clicks === null ? 0 : toSafeInt(x.link_clicks),
          purchases: x.purchases === null ? null : toSafeInt(x.purchases),
          purchaseValue: x.purchase_value === null ? null : Number(x.purchase_value),
        }))
        .sort((a, b) => a.day - b.day || a.ad - b.ad);
    },

    /** Klasifikasi akuisisi per order (kunci: ID order eksternal). Order tanpa baris kredit tidak muncul. */
    async attribution(storeUuid: string): Promise<Map<string, OrderAttribution>> {
      const list = await adList(storeUuid);
      const idx = new Map(list.map((a, i) => [a.id, i]));
      // Puluhan ribu baris dikirim sebagai satu JSON: jauh lebih murah diurai daripada baris pg satu per satu.
      const [packed] = await rows<{ j: string | null }>(
        o.db(),
        `select json_agg(json_build_array(ord.external_id, c.kind, t.ad_id::text, t.match_by, c.candidates,
                  exists (select 1 from credits w where w.order_id = ord.id and w.kind = 'assist')))::text as j
           from orders ord
           join credits c on c.order_id = ord.id and c.kind <> 'assist'
           left join touches t on t.id = c.touch_id
          where ord.store_id = $1`,
        [storeUuid],
      );
      const out = new Map<string, OrderAttribution>();
      for (const [ext, kind, adId, matchBy, candidates, wa] of JSON.parse(packed?.j ?? "[]") as [string, AttrClass, string | null, string | null, string[] | null, boolean][]) {
        out.set(ext, {
          ad: kind === "primary" && adId !== null ? (idx.get(adId) ?? null) : null,
          attr: kind,
          byName: kind === "primary" && matchBy === "name",
          waAssist: wa,
          ambiguousAds: (candidates ?? []).map((c) => idx.get(c)).filter((n): n is number => n !== undefined),
        });
      }
      return out;
    },

    status(storeUuid: string, range: { from: string; to: string; level: AdLevel }): Promise<MetaStatus | null> {
      return loadMetaStatus(o.db(), storeUuid, range, o.now(), o.staleAfterMinutes);
    },

    /** Reach/frequency untuk tingkat dan rentang PERSIS yang diambil langsung (kunci: ID eksternal entitas). */
    async period(storeUuid: string, level: AdLevel, from: string, to: string): Promise<Map<string, PeriodMetric>> {
      const r = await rows<{ entity_ext: string; reach: string | null; frequency: string | null }>(
        o.db(),
        `select m.entity_ext, m.reach::text, m.frequency::text from ad_period_metrics m
           join ad_accounts ac on ac.id = m.account_id
          where m.level = $2 and m.starts_on = $3 and m.ends_on = $4 and ${CONSOLIDATED}
            and exists (select 1 from ad_store_links l where l.account_id = m.account_id and l.store_id = $1)`,
        [storeUuid, level, from, to],
      );
      return new Map(r.map((x) => [x.entity_ext, { reach: x.reach === null ? null : toSafeInt(x.reach), frequency: x.frequency === null ? null : Number(x.frequency) }]));
    },
  };
}
