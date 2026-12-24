import type { AdEvaluation, MetaClaim } from "@/types/api";
import { clampToData, dateToDay, liveToday, money, type DayRange, type InsightFact, type OrderFact } from "./metrics";
import { paidDays } from "./order-index";
import { PRD_PARAMS } from "./saran";

export interface AdFact {
  id: number;
  name: string;
  product: number;
  campaign: string;
  frequency: number;
  prevFreq: number;
}

/** Demo/test: evaluasi (dan frekuensi) fixture hanya matang untuk 1–15 Des 2026. */
export const ADS_EVAL_RANGE: DayRange = { from: 15, to: 29 };
export const AD_RULES = { minPaid: 10, roasOk: 3.5, cpaUp: 1.2, ctrDown: 0.8, freqUp: 1.2 } as const;

/** Live: rentang matang = berakhir minimal `maturityLagDays` sebelum hari selesai terakhir (sama dengan saran). */
export function isEvalRange(r: DayRange): boolean {
  const today = liveToday();
  return today ? r.to <= dateToDay(today) - 1 - PRD_PARAMS.maturityLagDays : r.from === ADS_EVAL_RANGE.from && r.to === ADS_EVAL_RANGE.to;
}

/** "AD-001" untuk indeks 0. */
export const adApiId = (index: number): string => "AD-" + String(index + 1).padStart(3, "0");

/** "AD-001" → 0; null bila format salah. */
export function parseAdId(id: string): number | null {
  const m = /^AD-(\d{3})$/.exec(id);
  return m ? Number(m[1]) - 1 : null;
}

export interface AdPeriodStats {
  spend: number;
  impressions: number;
  clicks: number;
  paid: number;
  revenue: number;
  /** Klaim Meta; null bila ada hari beriklan yang belum punya nilainya. */
  metaPurchases: number | null;
  metaValue: number | null;
  ctr: number | null;
  cpc: number | null;
  cpm: number | null;
  /** null bila 0 order lunas. */
  cpa: number | null;
  /** null bila belanja 0. */
  roas: number | null;
  /** Order lunas teratribusi lewat nama iklan (bagian dari paid). */
  namedPaid: number;
}

/** Jumlah yang menjadi null begitu satu bagiannya tidak diketahui. */
export const addKnown = (acc: number | null, v: number | null | undefined): number | null => (acc === null || v === null || v === undefined ? null : acc + v);

export function metaClaim(spend: number, purchases: number | null, value: number | null): MetaClaim {
  return {
    purchases,
    purchase_value: value === null ? null : money(value),
    roas: value === null || spend <= 0 ? null : value / spend,
    cpa: purchases === null || purchases <= 0 ? null : money(spend / purchases),
    profit: value === null ? null : money(value - spend),
  };
}

/** Statistik satu iklan; order dicocokkan dengan `ad === id` (0 valid, bukan truthiness). */
export function adPeriodStats(
  adId: number,
  orders: readonly OrderFact[],
  insights: readonly InsightFact[],
  range: DayRange,
): AdPeriodStats {
  const c = clampToData(range);
  let spend = 0;
  let impressions = 0;
  let clicks = 0;
  let paid = 0;
  let revenue = 0;
  let namedPaid = 0;
  let metaPurchases: number | null = 0;
  let metaValue: number | null = 0;
  if (c) {
    for (const i of insights) {
      if (i.ad === adId && i.day >= c.from && i.day <= c.to) {
        spend += i.spend;
        impressions += i.impressions;
        clicks += i.linkClicks;
        metaPurchases = addKnown(metaPurchases, i.purchases);
        metaValue = addKnown(metaValue, i.purchaseValue);
      }
    }
    for (const d of paidDays(orders, c.from, c.to)) {
      const t = d.byAd.get(adId);
      if (t) {
        paid += t.count;
        revenue += t.revenue;
      }
      namedPaid += d.namedByAd.get(adId)?.count ?? 0;
    }
  }
  return {
    spend,
    impressions,
    clicks,
    paid,
    revenue,
    namedPaid,
    metaPurchases,
    metaValue,
    ctr: impressions > 0 ? (clicks / impressions) * 100 : null,
    cpc: clicks > 0 ? spend / clicks : null,
    cpm: impressions > 0 ? (1000 * spend) / impressions : null,
    cpa: paid > 0 ? Math.round(spend / paid) : null,
    roas: spend > 0 ? revenue / spend : null,
  };
}

export interface AdsTotals {
  spend: number;
  attributedPaid: number;
  attributedRevenue: number;
  roas: number | null;
  cpa: number | null;
  /** Belanja iklan yang tidak menghasilkan order lunas teratribusi. */
  spendWithoutOrders: number;
  /** Order lunas tanpa atribusi iklan (tetap dihitung di omzet). */
  unattributedPaid: number;
}

export function adsTotals(
  ads: readonly AdFact[],
  orders: readonly OrderFact[],
  insights: readonly InsightFact[],
  range: DayRange,
): AdsTotals {
  const c = clampToData(range);
  let spend = 0;
  let attributedPaid = 0;
  let attributedRevenue = 0;
  let unattributedPaid = 0;
  if (c) {
    for (const i of insights) if (i.day >= c.from && i.day <= c.to) spend += i.spend;
    for (const d of paidDays(orders, c.from, c.to)) {
      for (const [ad, t] of d.byAd) {
        if (ad === null) unattributedPaid += t.count;
        else {
          attributedPaid += t.count;
          attributedRevenue += t.revenue;
        }
      }
    }
  }
  const spendWithoutOrders = ads.reduce((s, a) => {
    const st = adPeriodStats(a.id, orders, insights, range);
    return st.paid === 0 ? s + st.spend : s;
  }, 0);
  return {
    spend,
    attributedPaid,
    attributedRevenue,
    roas: spend > 0 ? attributedRevenue / spend : null,
    cpa: attributedPaid > 0 ? Math.round(spend / attributedPaid) : null,
    spendWithoutOrders,
    unattributedPaid,
  };
}

export interface EvalInput {
  metaStale: boolean;
  evalRange: boolean;
  paid: number;
  cpa: number | null;
  prevCpa: number | null;
  ctr: number | null;
  prevCtr: number | null;
  frequency: number | null;
  prevFrequency: number | null;
  roas: number | null;
  /** Reach/frequency belum diambil langsung dari sumber: hanya penilaian fatigue yang ditahan (PRD 18). */
  fatigueHeld?: boolean;
  /** Ada order dengan atribusi ambigu pada iklan ini: saran per iklan ditahan (U27). */
  attributionAmbiguous?: boolean;
}

const f1 = (v: number) => v.toLocaleString("id-ID", { maximumFractionDigits: 1 });

/** Aturan mengikuti adStatus prototipe. Hasil hanya saran; tidak mengubah iklan. */
export function evaluateAd(i: EvalInput): { evaluation: AdEvaluation; note: string } {
  if (i.metaStale) return { evaluation: "held", note: "Data Meta tertunda. Evaluasi ditahan sampai sinkronisasi selesai." };
  if (i.attributionAmbiguous) {
    return { evaluation: "held", note: "Atribusi order ambigu pada iklan ini. Saran per iklan ditahan sampai bukti klik jelas." };
  }
  if (i.paid < AD_RULES.minPaid) {
    return {
      evaluation: "insufficient",
      note:
        i.paid === 0
          ? "Belum ada order lunas teratribusi; belanja tetap tercatat."
          : `Baru ${i.paid} order lunas teratribusi; minimal ${AD_RULES.minPaid} untuk dinilai.`,
    };
  }
  if (!i.evalRange) {
    return {
      evaluation: "insufficient",
      note: liveToday()
        ? `Rentang belum matang: pilih rentang yang berakhir minimal ${PRD_PARAMS.maturityLagDays + 1} hari lalu. Saran per iklan memakai rentang matang sendiri.`
        : "Evaluasi hanya tersedia untuk rentang 1–15 Des 2026 (frekuensi dan pembanding matang).",
    };
  }
  if (i.fatigueHeld) {
    return { evaluation: "held", note: "Jangkauan dan frekuensi belum lengkap. Penilaian fatigue ditahan; belanja tetap dihitung." };
  }
  if (
    i.cpa !== null &&
    i.prevCpa !== null &&
    i.ctr !== null &&
    i.prevCtr !== null &&
    i.frequency !== null &&
    i.prevFrequency !== null &&
    i.cpa >= AD_RULES.cpaUp * i.prevCpa &&
    i.ctr <= AD_RULES.ctrDown * i.prevCtr &&
    i.frequency >= AD_RULES.freqUp * i.prevFrequency
  ) {
    const ctrDown = f1(100 * (1 - i.ctr / i.prevCtr));
    return {
      evaluation: "fatigue",
      note: `Frekuensi naik dari ${f1(i.prevFrequency)} ke ${f1(i.frequency)} dan CTR turun ${ctrDown}%. Periksa materi dan audiens sebelum menaikkan anggaran.`,
    };
  }
  if (i.roas !== null && i.roas >= AD_RULES.roasOk) return { evaluation: "ok", note: "ROAS internal di atas ambang 3,5×." };
  return { evaluation: "watch", note: "ROAS internal di bawah 3,5×. Pantau sebelum mengubah anggaran." };
}
