// Mesin saran iklan (PRD 17). Fungsi murni: tanpa Next, basis data atau jam sistem.
// Hanya menghasilkan usulan. Perubahan budget tetap dikerjakan manual di platform iklan.
//
// Urutan prioritas (angka kecil menang):
//   1 kualitas data   -> tahan keputusan performa (peringatan pagu tetap muncul)
//   2 batas biaya     -> pagu habis, belanja matang >= 2x target CPA tanpa paid, margin tidak positif
//   3 turunkan        -> CPA > 120% target pada dua periode matang, atau kontribusi negatif
//   4 fatigue         -> frekuensi naik >= 20%, CTR turun >= 20%, CPA naik >= 20%
//   5 naikkan         -> CPA <= 90% target, kontribusi positif pada dua periode, ada sisa pagu
//   6 pertahankan     -> sisanya, dengan bukti yang masih diperlukan
//
// Semua ambang adalah parameter uji (`SaranParams`) yang bisa dikonfigurasi dan berversi.
import { z } from "zod";
import { dayToDate, type DayRange } from "./metrics";

export type SaranAction = "data_hold" | "budget_exhausted" | "loss_limit" | "hold_scale" | "reduce" | "fatigue" | "increase" | "maintain";

export const SARAN_PRIORITY: Record<SaranAction, number> = {
  data_hold: 1,
  budget_exhausted: 2,
  loss_limit: 2,
  hold_scale: 2,
  reduce: 3,
  fatigue: 4,
  increase: 5,
  maintain: 6,
};

export const SARAN_TITLE: Record<SaranAction, string> = {
  data_hold: "Data belum bisa dipakai",
  budget_exhausted: "Pagu iklan habis",
  loss_limit: "Batas rugi terlewati",
  hold_scale: "Tahan scale: margin tidak positif",
  reduce: "Turunkan budget",
  fatigue: "Indikasi fatigue",
  increase: "Naikkan budget",
  maintain: "Pertahankan",
};

const ratio = z.number().positive().max(10);

/** Parameter uji. Nilai bawaan mengikuti usulan PRD 17 dan harus dikalibrasi pemilik. */
export const saranParamsSchema = z.object({
  version: z.string().min(3).max(60),
  /** Panjang satu rentang matang (hari). PRD: 7. */
  windowDays: z.number().int().min(1).max(31),
  /** Hari menunggu pembayaran setelah klik sebelum rentang dianggap matang. PRD: batas bayar 7 hari. */
  maturityLagDays: z.number().int().min(0).max(30),
  /** Minimum per periode untuk saran performa. PRD: 10 paid dan 2.000 impresi. */
  minPaid: z.number().int().min(1),
  minImpressions: z.number().int().min(1),
  /** Kontribusi per order yang ingin disisakan; target CPA = batas CPA dikurangi nilai ini. */
  contributionPerOrder: z.number().int().min(0),
  /** Batas rugi: belanja matang minimal kelipatan ini dari target CPA tanpa paid. PRD: 2. */
  lossLimitMultiple: ratio,
  /** Turunkan bila CPA lebih dari rasio ini terhadap target pada dua periode. PRD: 1,2. */
  reduceCpaRatio: ratio,
  reduceStepPct: z.number().int().min(1).max(100),
  /** Fatigue: frekuensi naik, CTR turun, CPA naik minimal sebesar ini (0,2 = 20%). */
  fatigueFreqUp: z.number().min(0).max(5),
  fatigueCtrDown: z.number().min(0).max(1),
  fatigueCpaUp: z.number().min(0).max(5),
  /** Naikkan bila CPA paling tinggi rasio ini dari target pada dua periode. PRD: 0,9. */
  increaseCpaRatio: ratio,
  increaseStepPct: z.number().int().min(1).max(100),
  /** Tunggu setelah perubahan dilaksanakan sebelum usulan kenaikan berikutnya. PRD: 72 jam. */
  cooldownHours: z.number().int().min(0).max(24 * 30),
  /** Jarak ke tinjauan berikutnya (hari) menurut jenis saran. */
  reviewDays: z.object({
    data_hold: z.number().int().min(0),
    budget_exhausted: z.number().int().min(0),
    loss_limit: z.number().int().min(0),
    hold_scale: z.number().int().min(0),
    reduce: z.number().int().min(0),
    fatigue: z.number().int().min(0),
    increase: z.number().int().min(0),
    maintain: z.number().int().min(0),
  }),
});
export type SaranParams = z.infer<typeof saranParamsSchema>;

/** Usulan PRD 17 apa adanya (dipakai live). */
export const PRD_PARAMS: SaranParams = {
  version: "saran-v1",
  windowDays: 7,
  maturityLagDays: 7,
  minPaid: 10,
  minImpressions: 2000,
  contributionPerOrder: 25_000,
  lossLimitMultiple: 2,
  reduceCpaRatio: 1.2,
  reduceStepPct: 10,
  fatigueFreqUp: 0.2,
  fatigueCtrDown: 0.2,
  fatigueCpaUp: 0.2,
  increaseCpaRatio: 0.9,
  increaseStepPct: 10,
  cooldownHours: 72,
  reviewDays: { data_hold: 1, budget_exhausted: 1, loss_limit: 1, hold_scale: 7, reduce: 3, fatigue: 3, increase: 3, maintain: 3 },
};

/**
 * Profil simulasi: fixture hanya punya reach/frekuensi untuk 1–15 Des dan 16–30 Nov (15 hari), dan fixture dianggap matang.
 * Jendela diselaraskan ke rentang itu supaya fatigue bisa dinilai. Bukan kalibrasi bisnis.
 */
export const FIXTURE_PARAMS: SaranParams = { ...PRD_PARAMS, version: "saran-v1-simulasi", windowDays: 15, maturityLagDays: 0 };

export function parseSaranParams(raw: unknown): { ok: true; value: SaranParams } | { ok: false; message: string } {
  const r = saranParamsSchema.safeParse(raw);
  return r.success ? { ok: true, value: r.data } : { ok: false, message: r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") };
}

// ---------------------------------------------------------------------------------------------
// Keputusan pemilik B1.6–B1.8 (ops_settings `aktivasi.keputusan`, ditulis alat impor aktivasi)
// ---------------------------------------------------------------------------------------------

export const KEPUTUSAN_KEY = "aktivasi.keputusan";
/** Usulan formulir B1.6; dipakai sampai pemilik memutuskan. */
export const DEFAULT_TEST_CAPACITY = 2;

// Butir yang rusak diabaikan sendiri-sendiri (kembali ke bawaan), tanpa menggugurkan butir lain.
export const keputusanIklanSchema = z.object({
  "B1.6": z.number().int().min(1).optional().catch(undefined),
  "B1.7": z.union([z.object({ kali_target_cpa: z.number().int().min(1) }), z.object({ rupiah: z.number().int().min(1) })]).optional().catch(undefined),
  "B1.8": z.record(z.string(), z.union([z.number().int().min(1), z.literal("hitung_dari_margin")])).optional().catch(undefined),
});
export type KeputusanIklan = z.infer<typeof keputusanIklanSchema>;

// ---------------------------------------------------------------------------------------------
// Masukan
// ---------------------------------------------------------------------------------------------

export interface PeriodStat {
  range: DayRange;
  spend: number;
  impressions: number;
  clicks: number;
  paid: number;
  revenue: number;
  /** null bila belum terukur. */
  cpa: number | null;
  ctr: number | null;
  /** Frekuensi diambil langsung dari laporan periode; null = belum diambil (bukan nol). */
  frequency: number | null;
}

/** Ekonomi satu order produk (rupiah bulat). null di tingkat Economics = belum bisa dihitung. */
export interface Economics {
  netSalesPerOrder: number;
  hppPerOrder: number;
  variablePerOrder: number;
}

export interface SaranInput {
  adId: string;
  adName: string;
  productName: string;
  /** Hari selesai terakhir (indeks hari data). */
  asOfDay: number;
  /** Waktu evaluasi (ISO) untuk menghitung jeda 72 jam. */
  nowMs: number;
  current: PeriodStat | null;
  previous: PeriodStat | null;
  /** null bila HPP atau penjualan produk belum bisa dihitung. */
  economics: Economics | null;
  /** Penyebab ekonomi tidak tersedia, mis. COST_MISSING, FEE_MISSING atau NO_SALES. */
  economicsReason: string | null;
  budget: { limit: number | null; spent: number } | null;
  /** Alasan penahan data dari sinkron (META_STALE, META_PARTIAL, META_ACCESS_ERROR, META_ACCOUNT_MISMATCH, ...). */
  metaHoldReasons: readonly string[];
  attributionAmbiguous: boolean;
  /** Reach dan frekuensi belum diambil untuk rentang ini. */
  fatigueHeld: boolean;
  /** Perubahan platform terakhir yang sudah dilaksanakan manual (dicatat pada keputusan). */
  lastAppliedAtMs: number | null;
  /** B1.8: target CPA produk yang diputuskan pemilik (rupiah); kosong = dihitung dari margin. */
  targetCpaDecided?: number | null;
  /** B1.7: batas rugi per tes sudah diputuskan. Kelipatannya ada di params; `rupiah` = batas angka tetap. */
  lossLimitDecided?: { rupiah: number | null } | null;
  /** B1.6: tes yang sedang berjalan dibanding kapasitas. */
  testSlots?: { running: number; limit: number; decided: boolean } | null;
}

// ---------------------------------------------------------------------------------------------
// Keluaran
// ---------------------------------------------------------------------------------------------

export interface SaranReason {
  code: string;
  text: string;
}

export interface SaranAlert {
  action: SaranAction;
  code: string;
  text: string;
}

export interface SaranLimits {
  /** Batas CPA sebelum biaya tetap = penjualan bersih - HPP - biaya variabel per order. */
  cpaLimit: number;
  /** Target CPA = batas CPA - kontribusi yang diinginkan. null bila tidak positif. */
  cpaTarget: number | null;
  /** ROAS impas dan ROAS target (penjualan bersih / CPA). */
  roasBreakEven: number | null;
  roasTarget: number | null;
  contributionPerOrder: number;
}

export interface SaranResult {
  action: SaranAction;
  priority: number;
  title: string;
  summary: string;
  reasons: SaranReason[];
  /** Peringatan yang tetap tampil walau saran utamanya lain (mis. pagu habis saat data belum matang). */
  alerts: SaranAlert[];
  /** Bukti yang masih diperlukan sebelum saran performa bisa dikeluarkan. */
  neededEvidence: string[];
  /** Kode alasan tahan data (hanya action data_hold). */
  holdCodes: string[];
  limits: SaranLimits | null;
  proposal: { kind: "increase" | "reduce"; stepPct: number; note: string } | null;
  /** Cek penyebab sebelum menurunkan budget. */
  checks: string[];
  current: PeriodStat | null;
  previous: PeriodStat | null;
  /** Hari tinjau berikutnya (YYYY-MM-DD). */
  reviewAt: string;
  ruleVersion: string;
  /** Selalu false: aplikasi tidak mengubah platform iklan. */
  platformChange: false;
}

// ---------------------------------------------------------------------------------------------
// Rentang matang
// ---------------------------------------------------------------------------------------------

/** Dua rentang berurutan sama panjang yang sudah matang pada hari `asOfDay`. */
export function matureWindows(asOfDay: number, p: Pick<SaranParams, "windowDays" | "maturityLagDays">): { current: DayRange; previous: DayRange } {
  const to = asOfDay - p.maturityLagDays;
  const current = { from: to - p.windowDays + 1, to };
  return { current, previous: { from: current.from - p.windowDays, to: current.from - 1 } };
}

/** Batas CPA dan target (PRD 17, contoh Rp100.000, HPP Rp15.000, variabel Rp10.000 -> batas Rp75.000, target Rp50.000). */
export function cpaLimits(e: Economics, contributionPerOrder: number): SaranLimits {
  const limit = Math.floor(e.netSalesPerOrder - e.hppPerOrder - e.variablePerOrder);
  const target = limit - contributionPerOrder;
  return {
    cpaLimit: limit,
    cpaTarget: target > 0 ? target : null,
    roasBreakEven: limit > 0 ? round2(e.netSalesPerOrder / limit) : null,
    roasTarget: target > 0 ? round2(e.netSalesPerOrder / target) : null,
    contributionPerOrder,
  };
}

/** Pakai target CPA keputusan pemilik; tidak pernah di atas batas CPA (di atasnya setiap order merugi). */
function withTargetCpa(l: SaranLimits, netSales: number, decided: number): SaranLimits {
  if (l.cpaLimit <= 0) return l;
  const target = Math.min(decided, l.cpaLimit);
  return { ...l, cpaTarget: target, roasTarget: round2(netSales / target), contributionPerOrder: l.cpaLimit - target };
}

/** Toleransi pembulatan floating point pada perbandingan ambang relatif. */
const EPS = 1e-9;
const round2 = (n: number) => Math.round(n * 100) / 100;
const rp = (n: number) => "Rp" + Math.round(n).toLocaleString("id-ID");
const num = (n: number) => n.toLocaleString("id-ID");
const f1 = (n: number) => n.toLocaleString("id-ID", { maximumFractionDigits: 1 });
const pct = (n: number) => `${f1(n * 100)}%`;
const sampleOk = (s: PeriodStat | null, p: SaranParams): boolean => !!s && s.paid >= p.minPaid && s.impressions >= p.minImpressions;

const HOLD_TEXT: Record<string, string> = {
  META_STALE: "Sinkron Meta lebih dari 60 menit tanpa hasil lengkap",
  META_PARTIAL: "Laporan Meta baru sebagian",
  META_ACCESS_ERROR: "Akses Meta gagal",
  META_ACCOUNT_MISMATCH: "Akun, zona atau mata uang Meta tidak sebanding",
  META_SPEND_INCOMPLETE: "Belanja harian belum lengkap",
  ATTRIBUTION_AMBIGUOUS: "Atribusi order ambigu pada iklan ini",
  COST_MISSING: "HPP produk belum diisi",
  FEE_MISSING: "Biaya transaksi produk belum tercatat di keuangan",
  NO_SALES: "Belum ada penjualan produk pada rentang untuk menghitung nilai per order",
  WINDOW_OUT_OF_DATA: "Rentang matang di luar data yang tersimpan",
};
const holdText = (c: string): string => HOLD_TEXT[c] ?? c;

const dayPlus = (day: number, n: number): string => dayToDate(day + n);

// ---------------------------------------------------------------------------------------------
// Mesin
// ---------------------------------------------------------------------------------------------

export function suggest(i: SaranInput, p: SaranParams): SaranResult {
  const cur = i.current;
  const prev = i.previous;
  const decidedTarget = i.targetCpaDecided ?? null;
  let limits = i.economics ? cpaLimits(i.economics, p.contributionPerOrder) : null;
  if (limits && decidedTarget !== null) limits = withTargetCpa(limits, i.economics!.netSalesPerOrder, decidedTarget);
  const alerts: SaranAlert[] = [];
  // Keputusan pemilik yang ikut menentukan saran; ditambahkan di akhir alasan.
  const decisions: SaranReason[] = [];
  if (limits && limits.cpaLimit > 0 && decidedTarget !== null) {
    decisions.push({
      code: "KEPUTUSAN_TARGET_CPA",
      text: `Target CPA ${rp(limits.cpaTarget!)} dari keputusan pemilik B1.8 (batas margin ${rp(limits.cpaLimit)})${decidedTarget > limits.cpaLimit ? `; angka keputusan ${rp(decidedTarget)} dibatasi ke batas margin` : ""}.`,
    });
  }
  if (i.lossLimitDecided) {
    const fixed = i.lossLimitDecided.rupiah;
    decisions.push({ code: "KEPUTUSAN_BATAS_RUGI", text: `Batas rugi per tes ${fixed !== null ? rp(fixed) : `${p.lossLimitMultiple}x target CPA`} dari keputusan pemilik B1.7.` });
  }
  const result = (action: SaranAction, summary: string, extra: Partial<SaranResult> = {}): SaranResult => ({
    action,
    priority: SARAN_PRIORITY[action],
    title: SARAN_TITLE[action],
    summary,
    reasons: [],
    alerts,
    neededEvidence: [],
    holdCodes: [],
    limits,
    proposal: null,
    checks: [],
    current: cur,
    previous: prev,
    reviewAt: dayPlus(i.asOfDay, p.reviewDays[action]),
    ruleVersion: p.version,
    platformChange: false,
    ...extra,
    ...(action === "data_hold" ? {} : { reasons: [...(extra.reasons ?? []), ...decisions] }),
  });

  // Peringatan pagu selalu dievaluasi lebih dulu dan tidak menunggu data matang.
  const b = i.budget;
  const budgetOut = !!b && b.limit !== null && b.spent >= b.limit;
  if (budgetOut && b && b.limit !== null) {
    alerts.push({
      action: "budget_exhausted",
      code: "BUDGET_EXHAUSTED",
      text: `Belanja bulan ini ${rp(b.spent)} sudah mencapai pagu ${rp(b.limit)}. Tidak ada kenaikan budget; periksa alur dan tinjau penghentian.`,
    });
  }

  // 1. Kualitas data
  const hold: string[] = [];
  for (const r of i.metaHoldReasons) if (!hold.includes(r)) hold.push(r);
  if (i.attributionAmbiguous) hold.push("ATTRIBUTION_AMBIGUOUS");
  if (i.economicsReason) hold.push(i.economicsReason);
  if (!cur) hold.push("WINDOW_OUT_OF_DATA");
  if (hold.length > 0) {
    return result("data_hold", `Keputusan performa ditahan: ${hold.map(holdText).join("; ")}.`, {
      holdCodes: hold,
      reasons: hold.map((c) => ({ code: c, text: holdText(c) })),
      neededEvidence: ["Data lengkap dari sumber, lalu evaluasi ulang", "Tugas perbaikan untuk PIC data"],
    });
  }
  // Dari sini cur dan limits pasti ada.
  const c = cur as PeriodStat;
  const lim = limits as SaranLimits;

  // 2. Batas biaya: semua temuan prioritas 2 dicatat sebagai peringatan; yang pertama menjadi saran utama.
  const target = lim.cpaTarget ?? lim.cpaLimit;
  if (lim.cpaLimit <= 0) {
    const e = i.economics!;
    alerts.push({
      action: "hold_scale",
      code: "MARGIN_NOT_POSITIVE",
      text: `Penjualan bersih ${rp(e.netSalesPerOrder)} dikurangi HPP ${rp(e.hppPerOrder)} dan biaya variabel ${rp(e.variablePerOrder)} tidak menyisakan margin. Tahan scale sampai harga atau biaya diperbaiki.`,
    });
  } else {
    const fixed = i.lossLimitDecided?.rupiah ?? null;
    if (c.paid === 0 && c.spend >= (fixed ?? p.lossLimitMultiple * target)) {
      alerts.push({
        action: "loss_limit",
        code: "LOSS_LIMIT",
        text:
          fixed !== null
            ? `Belanja matang ${rp(c.spend)} tanpa order lunas teratribusi sudah mencapai batas rugi per tes ${rp(fixed)}.`
            : `Belanja matang ${rp(c.spend)} sudah ${f1(c.spend / target)}x target CPA ${rp(target)} tanpa order lunas teratribusi (batas ${p.lossLimitMultiple}x).`,
      });
    }
  }
  if (alerts.length > 0) {
    const first = alerts[0]!;
    return result(first.action, first.text, {
      reasons: alerts.map((a) => ({ code: a.code, text: a.text })),
      checks:
        first.action === "hold_scale"
          ? ["Periksa harga jual, HPP dan biaya transaksi"]
          : ["Periksa alur checkout, halaman tujuan dan pembayaran", "Tinjau penghentian iklan di platform (manual)"],
    });
  }
  // Dua periode matang yang sebanding diperlukan untuk saran relatif.
  const needed: string[] = [];
  if (!prev) needed.push("Rentang pembanding sebelumnya belum ada pada data");
  if (!sampleOk(c, p)) needed.push(`Periode ini ${num(c.paid)}/${num(p.minPaid)} order lunas dan ${num(c.impressions)}/${num(p.minImpressions)} impresi`);
  if (prev && !sampleOk(prev, p)) needed.push(`Periode sebelumnya ${num(prev.paid)}/${num(p.minPaid)} order lunas dan ${num(prev.impressions)}/${num(p.minImpressions)} impresi`);
  const comparable = !!prev && sampleOk(c, p) && sampleOk(prev, p);

  const recentChange = i.lastAppliedAtMs !== null && i.lastAppliedAtMs > i.nowMs - p.cooldownHours * 3_600_000;
  const changeDay = i.lastAppliedAtMs === null ? null : Math.floor((i.lastAppliedAtMs - Date.UTC(2026, 10, 16) + 7 * 3_600_000) / 86_400_000);
  if (recentChange) needed.push(`Perubahan terakhir belum ${p.cooldownHours} jam; tunggu bukti matang baru`);
  else if (changeDay !== null && changeDay >= c.range.from) needed.push("Ada perubahan di dalam rentang saat ini; tunggu rentang matang baru");

  if (comparable && prev && c.cpa !== null && prev.cpa !== null) {
    const r = p.reduceCpaRatio;
    // 3. Turunkan
    const overTarget = c.cpa > r * target && prev.cpa > r * target;
    const negative = c.cpa > lim.cpaLimit && prev.cpa > lim.cpaLimit;
    if (overTarget || negative) {
      const text = negative
        ? `CPA ${rp(c.cpa)} dan ${rp(prev.cpa)} melewati batas CPA ${rp(lim.cpaLimit)} pada dua periode: kontribusi per order negatif.`
        : `CPA ${rp(c.cpa)} dan ${rp(prev.cpa)} di atas ${pct(r)} target ${rp(target)} pada dua periode matang.`;
      return result("reduce", text, {
        reasons: [{ code: negative ? "CONTRIBUTION_NEGATIVE" : "CPA_OVER_TARGET", text }],
        proposal: { kind: "reduce", stepPct: p.reduceStepPct, note: `Kurangi ${p.reduceStepPct}% pada level pengatur budget bila penyebab iklan terkonfirmasi.` },
        checks: ["Harga atau promo berubah?", "Halaman tujuan (LP) berubah atau lambat?", "Pembayaran atau checkout bermasalah?", "Audiens atau penempatan berubah?"],
      });
    }

    // 4. Fatigue
    const freqKnown = !i.fatigueHeld && c.frequency !== null && prev.frequency !== null && prev.frequency > 0;
    if (freqKnown && c.ctr !== null && prev.ctr !== null && prev.ctr > 0 && prev.cpa > 0 && !recentChange && !(changeDay !== null && changeDay >= prev.range.from)) {
      const fUp = c.frequency! / prev.frequency! - 1;
      const cDown = 1 - c.ctr / prev.ctr;
      const aUp = c.cpa / prev.cpa - 1;
      if (fUp >= p.fatigueFreqUp - EPS && cDown >= p.fatigueCtrDown - EPS && aUp >= p.fatigueCpaUp - EPS) {
        const text = `Frekuensi naik ${pct(fUp)} (${f1(prev.frequency!)} ke ${f1(c.frequency!)}), CTR turun ${pct(cDown)} dan CPA naik ${pct(aUp)}. Ini hipotesis fatigue, bukan bukti pasti.`;
        const slots = i.testSlots ?? null;
        const full = !!slots && slots.running >= slots.limit;
        const capacity: SaranReason[] = slots
          ? [{ code: "KEPUTUSAN_KAPASITAS_TES", text: `Kapasitas tes bersamaan ${slots.running}/${slots.limit} terpakai (${slots.decided ? "keputusan pemilik B1.6" : "usulan bawaan, B1.6 belum diputuskan"}).` }]
          : [];
        return result("fatigue", text, {
          reasons: [{ code: "FATIGUE_SIGNALS", text }, ...capacity],
          neededEvidence: ["Pastikan materi dan audiens setara dengan periode sebelumnya"],
          checks: ["Tahan kenaikan budget", "Tinjau penempatan dan audiens", full ? "Kapasitas tes penuh: selesaikan satu tes dulu, baru uji materi pengganti" : "Siapkan materi pengganti untuk diuji"],
        });
      }
    }

    // 5. Naikkan
    const ir = p.increaseCpaRatio;
    const cheap = c.cpa <= ir * target && prev.cpa <= ir * target;
    const positive = c.cpa < lim.cpaLimit && prev.cpa < lim.cpaLimit;
    const remaining = b && b.limit !== null ? b.limit - b.spent : null;
    if (cheap && positive) {
      const block: string[] = [];
      if (!freqKnown) block.push("Frekuensi dan jangkauan periode ini belum lengkap sehingga sinyal fatigue belum bisa dipastikan");
      if (!b || b.limit === null) block.push("Pagu iklan bulan ini belum diatur");
      else if (remaining !== null && remaining <= 0) block.push("Pagu habis");
      if (recentChange) block.push(`Tunggu ${p.cooldownHours} jam sejak perubahan terakhir`);
      else if (changeDay !== null && changeDay >= c.range.from) block.push("Perubahan terakhir berada di dalam rentang saat ini");
      if (block.length === 0) {
        const text = `CPA ${rp(c.cpa)} dan ${rp(prev.cpa)} paling tinggi ${pct(ir)} dari target ${rp(target)} pada dua periode matang, kontribusi positif, sisa pagu ${rp(remaining ?? 0)} dan tanpa sinyal fatigue.`;
        return result("increase", text, {
          reasons: [{ code: "CPA_BELOW_TARGET", text }],
          proposal: { kind: "increase", stepPct: p.increaseStepPct, note: `Naikkan ${p.increaseStepPct}% pada level pengatur budget secara manual. Catat realisasi dan tunggu ${p.cooldownHours} jam sebelum evaluasi berikutnya.` },
          checks: ["Setelah perubahan, catat sebagai sudah dilaksanakan agar jeda berjalan"],
        });
      }
      needed.push(...block);
    }
  }

  // 6. Pertahankan
  if (needed.length === 0) needed.push("Belum ada pemicu baru; tunggu rentang matang berikutnya");
  const summary = comparable
    ? `Hasil campuran atau belum cukup bukti untuk mengubah budget. Bukti yang diperlukan: ${needed.join("; ")}.`
    : `Sampel atau pembanding belum cukup. Bukti yang diperlukan: ${needed.join("; ")}.`;
  return result("maintain", summary, {
    neededEvidence: needed,
    reasons: [{ code: "MIXED_OR_THIN", text: needed[0]! }],
  });
}

/** Satu-satunya tempat menyusun kunci saran yang stabil: aturan, iklan, hari evaluasi dan jenis saran. */
export const suggestionKey = (ruleVersion: string, adId: string, asOfDay: number, action: SaranAction): string =>
  `${ruleVersion}:${adId}:${dayToDate(asOfDay)}:${action}`;
