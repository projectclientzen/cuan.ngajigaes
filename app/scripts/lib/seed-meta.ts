// Seed Meta simulasi (P4): akun iklan, aturan produk, biaya harian, reach/frequency dan jejak klik untuk toko demo.
// Diisi LEWAT jalur sinkron yang sama dengan produksi (runDailySync/runPeriodSync) memakai sumber sintetis, bukan INSERT langsung,
// sehingga uji dan demo memakai kode yang sama. Tidak ada jaringan, token atau akun Meta asli.
import { Pool } from "pg";
import demo from "../../src/demo/demo.json";
import { demoMetaClaim } from "../../src/demo/meta-purchase";
import { loadMetaConfig } from "../../src/server/meta/config";
import { registerAdAccount } from "../../src/server/meta/accounts";
import { attributeOrders, recordTouch } from "../../src/server/meta/attribution";
import { FakeMetaSource, type MetaDailyRow } from "../../src/server/meta/source";
import { runDailySync, runPeriodSync, type SyncDeps } from "../../src/server/meta/sync";
import { uuidv5 } from "./uuid";

interface DemoAd { id: number; name: string; product: number; campaign: string; audience: string; frequency: number; prevFreq: number }
interface DemoInsight { day: number; date: string; ad: number; spend: number; impressions: number; linkClicks: number }
interface DemoOrder { id: string; day: number; date: string; ad: number | null; status: string }

const d = demo as unknown as { ads: DemoAd[]; insights: DemoInsight[]; orders: DemoOrder[] };

export const SEED_META = {
  accountExt: "1200000001",
  now: "2026-12-15T23:30:00+07:00",
  adExt: (id: number) => String(120000100 + id),
} as const;

export interface SeedMetaSummary {
  ads: number;
  insights: number;
  touches: number;
  classified: number;
}

export async function seedMetaSimulation(url: string): Promise<SeedMetaSummary> {
  const pool = new Pool({ connectionString: url, max: 3, application_name: "ngajigaes-seed-meta" });
  try {
    const storeUuid = uuidv5("store:store-demo");
    const connectionId = uuidv5("conn:store-demo:meta");
    const now = new Date(SEED_META.now);
    const src = new FakeMetaSource();
    const identity = { accountExt: SEED_META.accountExt, name: "NgajiGaes (akun iklan simulasi)", currency: "IDR", timezoneName: "Asia/Jakarta" };
    src.setIdentity(identity);

    // hierarki: satu kampanye per nama kampanye; satu ad set per (kampanye, audiens)
    const campaigns = [...new Set(d.ads.map((a) => a.campaign))];
    const adsets = [...new Set(d.ads.map((a) => `${a.campaign}|${a.audience}`))];
    const campExt = (a: DemoAd) => String(120000200 + campaigns.indexOf(a.campaign));
    const setExt = (a: DemoAd) => String(120000300 + adsets.indexOf(`${a.campaign}|${a.audience}`));
    const byId = new Map(d.ads.map((a) => [a.id, a]));

    const rowsOut: MetaDailyRow[] = d.insights.map((i) => {
      const a = byId.get(i.ad)!;
      const claim = demoMetaClaim(i.ad, i.spend);
      return {
        campaignExt: campExt(a), campaignName: a.campaign, adsetExt: setExt(a), adsetName: a.audience,
        adExt: SEED_META.adExt(a.id), adName: a.name, date: i.date, spend: String(i.spend),
        impressions: i.impressions, linkClicks: i.linkClicks, currency: "IDR",
        purchases: claim.purchases, purchaseValue: String(claim.purchaseValue),
      };
    });
    src.putDaily(identity.accountExt, rowsOut);

    const accountId = await registerAdAccount(pool, { connectionId, identity, storeId: storeUuid, startsOn: "2026-11-16" });
    const deps: SyncDeps = { client: src, now: () => now, config: { ...loadMetaConfig({}), pageSize: 500 }, sleep: async () => undefined, rand: () => 0 };
    const sync = await runDailySync(pool, deps, { accountId, kind: "backfill", since: "2026-11-16", until: "2026-12-15" });
    if (sync.status !== "published") throw new Error(`Seed Meta gagal: ${sync.status} ${sync.errorCode ?? ""} ${sync.message ?? ""}`);

    for (const a of d.ads) {
      await pool.query(
        `insert into ad_product_rules (store_id, ad_id, product_id, starts_on, share)
         select $1, a.id, $3, '2026-11-16', 1 from ads a where a.account_id = $2 and a.ad_ext = $4`,
        [storeUuid, accountId, uuidv5(`product:store-demo:${a.product}`), SEED_META.adExt(a.id)],
      );
    }

    // reach/frequency: tingkat iklan untuk 1-15 Des dan 16-30 Nov, serta tingkat lain untuk 1-15 Des (diambil langsung, bukan dijumlahkan)
    const cur = { since: "2026-12-01", until: "2026-12-15" };
    const prev = { since: "2026-11-16", until: "2026-11-30" };
    const impr = (adId: number, r: { since: string; until: string }) => d.insights.filter((i) => i.ad === adId && i.date >= r.since && i.date <= r.until).reduce((s, i) => s + i.impressions, 0);
    const adRows = (r: typeof cur, f: (a: DemoAd) => number) => d.ads.map((a) => ({ level: "ad" as const, entityExt: SEED_META.adExt(a.id), reach: Math.round(impr(a.id, r) / f(a)), frequency: String(f(a)) }));
    src.putPeriod(identity.accountExt, "ad", cur.since, cur.until, adRows(cur, (a) => a.frequency));
    src.putPeriod(identity.accountExt, "ad", prev.since, prev.until, adRows(prev, (a) => a.prevFreq));
    const sumReach = (ids: number[]) => Math.round(0.82 * ids.reduce((s, id) => s + Math.round(impr(id, cur) / byId.get(id)!.frequency), 0));
    src.putPeriod(identity.accountExt, "campaign", cur.since, cur.until, campaigns.map((c, k) => {
      const ids = d.ads.filter((a) => a.campaign === c).map((a) => a.id);
      return { level: "campaign" as const, entityExt: String(120000200 + k), reach: sumReach(ids), frequency: "1.9" };
    }));
    src.putPeriod(identity.accountExt, "adset", cur.since, cur.until, adsets.map((s, k) => {
      const ids = d.ads.filter((a) => `${a.campaign}|${a.audience}` === s).map((a) => a.id);
      return { level: "adset" as const, entityExt: String(120000300 + k), reach: sumReach(ids), frequency: "1.8" };
    }));
    src.putPeriod(identity.accountExt, "account", cur.since, cur.until, [{ level: "account", entityExt: identity.accountExt, reach: sumReach(d.ads.map((a) => a.id)), frequency: "2.0" }]);
    for (const [level, r] of [["ad", cur], ["ad", prev], ["campaign", cur], ["adset", cur], ["account", cur]] as const) {
      const p = await runPeriodSync(pool, deps, { accountId, level, since: r.since, until: r.until });
      if (p.status !== "published") throw new Error(`Seed reach ${level} gagal: ${p.status} ${p.errorCode ?? ""}`);
    }

    // jejak klik terverifikasi untuk setiap order yang teratribusi di data demo (ID iklan persis)
    const withAd = d.orders.filter((o) => o.ad !== null);
    const t = await pool.query(
      `insert into touches (store_id, order_id, ad_id, source, utm, click_ref, evidence_kind, match_status, touched_at)
       select $1, o.id, a.id, 'meta_paid',
              jsonb_build_object('utm_source', 'facebook', 'utm_medium', 'paid_social', 'utm_content', m.ad_ext),
              'sim-click-' || o.external_id, 'click_id', 'matched', o.ordered_at - interval '30 minutes'
         from unnest($2::text[], $3::text[]) as m(order_ext, ad_ext)
         join orders o on o.store_id = $1 and o.external_id = m.order_ext
         join ads a on a.account_id = $4 and a.ad_ext = m.ad_ext`,
      [storeUuid, withAd.map((o) => o.id), withAd.map((o) => SEED_META.adExt(o.ad!)), accountId],
    );
    let touches = t.rowCount ?? 0;

    // contoh kelas lain pada data tanpa atribusi (tidak mengubah angka P1: tidak ada kredit primary)
    const un = (from: string, to: string) => d.orders.filter((o) => o.ad === null && o.status === "Lunas" && o.date >= from && o.date <= to).map((o) => o.id);
    const dec = un("2026-12-01", "2026-12-15");
    const nov = un("2026-11-16", "2026-11-30");
    const orderUuid = async (ext: string) => (await pool.query<{ id: string }>("select id::text from orders where store_id = $1 and external_id = $2", [storeUuid, ext])).rows[0]!.id;
    const at = async (ext: string) => (await pool.query<{ t: Date }>("select ordered_at as t from orders where store_id = $1 and external_id = $2", [storeUuid, ext])).rows[0]!.t;
    const minus = (x: Date, min: number) => new Date(x.getTime() - min * 60_000);
    const [utmO, orgO, ambO] = [dec[0]!, dec[1]!, nov[0]!];
    await recordTouch(pool, { storeId: storeUuid, orderId: await orderUuid(utmO), source: "meta_paid", evidenceKind: "checkout_utm", utm: { utm_source: "facebook", utm_content: "materi-tidak-dikenal" }, touchedAt: minus(await at(utmO), 2) });
    await recordTouch(pool, { storeId: storeUuid, orderId: await orderUuid(orgO), source: "organic", evidenceKind: "none", utm: { utm_source: "instagram", utm_medium: "organic" }, touchedAt: minus(await at(orgO), 60) });
    const tAmb = minus(await at(ambO), 20);
    await recordTouch(pool, { storeId: storeUuid, orderId: await orderUuid(ambO), source: "meta_paid", evidenceKind: "click_id", clickRef: "sim-click-amb-1", adExt: SEED_META.adExt(0), touchedAt: tAmb });
    await recordTouch(pool, { storeId: storeUuid, orderId: await orderUuid(ambO), source: "meta_paid", evidenceKind: "click_id", clickRef: "sim-click-amb-2", adExt: SEED_META.adExt(1), touchedAt: tAmb });
    touches += 4;
    // dua order teratribusi dibantu WhatsApp: tetap satu penjualan, bantuan terlihat terpisah
    for (const o of withAd.filter((x) => x.date >= "2026-12-01" && x.status === "Lunas").slice(0, 2)) {
      await recordTouch(pool, { storeId: storeUuid, orderId: await orderUuid(o.id), source: "whatsapp", evidenceKind: "whatsapp_message", touchedAt: minus(await at(o.id), 5) });
      touches++;
    }

    const r = await attributeOrders(pool, storeUuid);
    const ins = await pool.query<{ n: string }>("select count(*)::text as n from ad_insights where account_id = $1", [accountId]);
    return { ads: d.ads.length, insights: Number(ins.rows[0]!.n), touches, classified: r.orders };
  } finally {
    await pool.end();
  }
}
