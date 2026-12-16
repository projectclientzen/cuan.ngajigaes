import { describe, expect, it } from "vitest";
import {
  bundleCreatesCycle,
  checkExperimentFields,
  effectiveUnitCost,
  fundsOf,
  measureExperiment,
  nextExperimentCode,
  planExperimentAction,
  planExperimentEdit,
  planProductPatch,
  stageOf,
  tabMatches,
  type ActionCtx,
  type ExperimentRecord,
  type ProductMeta,
} from "@/domain/produk";

const meta = (index: number, over: Partial<ProductMeta> = {}): ProductMeta => ({
  index,
  key: `k${index}`,
  sku: `SKU-${index}`,
  readiness: "ready",
  salesStatus: "inactive",
  checklist: { landing: true, payment: true, delivery: true, materials: true },
  ownerId: null,
  revision: 1,
  bundle: [],
  ...over,
});
const derived = { mapped: true, price: true, hpp: true };
const ctxFor = (all: ProductMeta[], over = {}) => ({ derived, openExperiments: 0, all, knownIndexes: new Set(all.map((m) => m.index)), ...over });

describe("status produk dan tab", () => {
  it("aktif dan diuji dapat bersamaan; Semua memuatnya satu kali (U14)", () => {
    const stage = stageOf("active", "ready");
    expect(stage).toBe("active");
    expect(tabMatches("active", stage, true)).toBe(true);
    expect(tabMatches("testing", stage, true)).toBe(true);
    expect(tabMatches("ready", stage, true)).toBe(false);
    expect(tabMatches("all", stage, true)).toBe(true);
  });
  it("siap tanpa tes masuk tab Siap; dengan tes pindah ke Diuji", () => {
    expect(tabMatches("ready", "ready", false)).toBe(true);
    expect(tabMatches("ready", "ready", true)).toBe(false);
    expect(tabMatches("testing", "ready", true)).toBe(true);
  });
  it("status testing lama diperlakukan sebagai belum dijual", () => {
    expect(stageOf("testing", "ready")).toBe("ready");
    expect(stageOf("testing", "draft")).toBe("draft");
  });
});

describe("planProductPatch", () => {
  const all = [meta(0), meta(1), meta(2)];
  it("mengaktifkan produk siap", () => {
    const r = planProductPatch(all[0]!, { sales_status: "active" }, ctxFor(all));
    expect(r.ok && r.next.salesStatus).toBe("active");
  });
  it("draf menjadi siap hanya bila cek kesiapan lengkap", () => {
    const draft = meta(0, { readiness: "draft", checklist: { landing: true } });
    const bad = planProductPatch(draft, { readiness: "ready" }, ctxFor([draft]));
    expect(bad).toMatchObject({ ok: false, status: 422, code: "CHECKLIST_INCOMPLETE" });
    const ok = planProductPatch(draft, { readiness: "ready", checklist: { payment: true, delivery: true, materials: true } }, ctxFor([draft]));
    expect(ok.ok).toBe(true);
    const noHpp = planProductPatch(draft, { readiness: "ready", checklist: { payment: true, delivery: true, materials: true } }, ctxFor([draft], { derived: { ...derived, hpp: false } }));
    expect(noHpp).toMatchObject({ ok: false, code: "CHECKLIST_INCOMPLETE" });
  });
  it("tidak bisa aktif sebelum siap", () => {
    const draft = meta(0, { readiness: "draft" });
    expect(planProductPatch(draft, { sales_status: "active" }, ctxFor([draft]))).toMatchObject({ ok: false, code: "NOT_READY" });
  });
  it("menolak kunci cek kesiapan tak dikenal", () => {
    expect(planProductPatch(all[0]!, { checklist: { hpp: true } }, ctxFor(all))).toMatchObject({ ok: false, code: "UNKNOWN_CHECKLIST_KEY" });
  });
  it("arsip ditahan selama eksperimen terbuka", () => {
    expect(planProductPatch(all[0]!, { sales_status: "retired" }, ctxFor(all, { openExperiments: 1 }))).toMatchObject({ ok: false, status: 409, code: "EXPERIMENT_OPEN" });
  });
  it("arsip hanya kembali ke tidak aktif", () => {
    const retired = meta(0, { salesStatus: "retired" });
    expect(planProductPatch(retired, { sales_status: "active" }, ctxFor([retired]))).toMatchObject({ ok: false, code: "SALES_TRANSITION" });
    expect(planProductPatch(retired, { sales_status: "inactive" }, ctxFor([retired])).ok).toBe(true);
  });
  it("produk aktif tidak bisa kembali ke draf", () => {
    const active = meta(0, { salesStatus: "active" });
    expect(planProductPatch(active, { readiness: "draft" }, ctxFor([active]))).toMatchObject({ ok: false, code: "ACTIVE_NEEDS_READY" });
  });
});

describe("bundel", () => {
  it("mendeteksi siklus langsung, tidak langsung dan diri sendiri", () => {
    const a = meta(0, { bundle: [{ componentIndex: 1, quantity: 1 }] });
    const b = meta(1, { bundle: [{ componentIndex: 2, quantity: 1 }] });
    const c = meta(2);
    expect(bundleCreatesCycle(2, [{ componentIndex: 0, quantity: 1 }], [a, b, c])).toBe(true);
    expect(bundleCreatesCycle(1, [{ componentIndex: 0, quantity: 1 }], [a, b, c])).toBe(true);
    expect(bundleCreatesCycle(2, [{ componentIndex: 2, quantity: 1 }], [a, b, c])).toBe(true);
    expect(bundleCreatesCycle(2, [{ componentIndex: 3, quantity: 1 }], [a, b, c, meta(3)])).toBe(false);
  });
  it("patch bundel memvalidasi jumlah, duplikat, komponen tak dikenal dan siklus", () => {
    const all = [meta(0), meta(1, { bundle: [{ componentIndex: 0, quantity: 1 }] })];
    const ctx = ctxFor(all);
    expect(planProductPatch(all[0]!, { bundle: [{ componentIndex: 1, quantity: 1 }] }, ctx)).toMatchObject({ ok: false, code: "BUNDLE_CYCLE" });
    expect(planProductPatch(all[0]!, { bundle: [{ componentIndex: 9, quantity: 1 }] }, ctx)).toMatchObject({ ok: false, code: "BUNDLE_UNKNOWN_COMPONENT" });
    expect(planProductPatch(all[1]!, { bundle: [{ componentIndex: 0, quantity: 0 }] }, ctx)).toMatchObject({ ok: false, code: "BUNDLE_QUANTITY" });
    expect(planProductPatch(all[1]!, { bundle: [{ componentIndex: 1, quantity: 1 }] }, ctx)).toMatchObject({ ok: false, code: "BUNDLE_SELF" });
    expect(planProductPatch(all[1]!, { bundle: [{ componentIndex: 0, quantity: 2 }, { componentIndex: 0, quantity: 1 }] }, ctx)).toMatchObject({ ok: false, code: "BUNDLE_DUPLICATE" });
  });
  it("HPP bundel = jumlah HPP komponen × jumlah", () => {
    expect(effectiveUnitCost(12_000, [], () => 5)).toBe(12_000);
    expect(effectiveUnitCost(12_000, [{ componentIndex: 1, quantity: 2 }, { componentIndex: 2, quantity: 1 }], (i) => (i === 1 ? 5_000 : 7_000))).toBe(17_000);
  });
});

const exp = (over: Partial<ExperimentRecord> = {}): ExperimentRecord => ({
  code: "EXP-001",
  productIndex: 0,
  ownerId: null,
  title: "Tes hook baru",
  hypothesis: "Hook pertanyaan menurunkan CPA dibanding hook pelajaran.",
  variable: "Hook",
  kind: "creative",
  status: "draft",
  startsOn: null,
  endsOn: null,
  spendCap: 2_000_000,
  lossLimit: 500_000,
  targetCpa: null,
  capacity: null,
  minEvidence: { min_orders: 10, min_days: 7 },
  verdict: null,
  verdictReason: null,
  verdictBy: null,
  verdictAt: null,
  reviewOn: null,
  reviewNote: null,
  revision: 1,
  createdAt: "2026-12-01T00:00:00+07:00",
  updatedAt: "2026-12-01T00:00:00+07:00",
  materials: [{ id: "m1", arm: "control", label: "Materi A", adRef: "AD-001", note: null }],
  decisions: [],
  ...over,
});
const act = (over: Partial<ActionCtx> = {}): ActionCtx => ({
  action: "start",
  today: "2026-12-15",
  stage: "active",
  readiness: "ready",
  budget: 24_000_000,
  reservedByOthers: 0,
  metaStale: false,
  evidenceMet: true,
  actor: "Mas Zen",
  decisionId: "d1",
  ...over,
});
const NOW = "2026-12-15T23:59:00+07:00";

describe("nilai eksperimen", () => {
  it("menerima data sah", () => {
    expect(checkExperimentFields({ ...exp(), materials: exp().materials })).toBeNull();
  });
  it.each([
    [{ spendCap: 0 }, "SPEND_CAP"],
    [{ lossLimit: 3_000_000 }, "LOSS_OVER_CAP"],
    [{ title: "ab" }, "TITLE"],
    [{ endsOn: "2026-11-01", startsOn: "2026-12-01" }, "DATE_ORDER"],
    [{ minEvidence: { min_orders: 0, min_days: 7 } }, "MIN_ORDERS"],
    [{ capacity: 0 }, "CAPACITY"],
    [{ materials: [{ label: "A", adRef: null }, { label: "a", adRef: null }] }, "MATERIAL_DUPLICATE"],
    [{ materials: [{ label: "A", adRef: "AD-001" }, { label: "B", adRef: "AD-001" }] }, "MATERIAL_AD_DUPLICATE"],
  ])("menolak %j", (over, code) => {
    const e = { ...exp(), ...over } as ExperimentRecord;
    expect(checkExperimentFields({ ...e, materials: e.materials })?.code).toBe(code);
  });
  it("kode berikutnya per toko", () => {
    expect(nextExperimentCode([])).toBe("EXP-001");
    expect(nextExperimentCode(["EXP-001", "EXP-009"])).toBe("EXP-010");
  });
});

describe("planExperimentAction", () => {
  it("start: reservasi dana dan tanggal mulai", () => {
    const r = planExperimentAction(exp(), act(), NOW);
    expect(r).toMatchObject({ ok: true, next: { status: "running", startsOn: "2026-12-15" } });
  });
  it("start ditolak tanpa dana, tanpa iklan, tanpa materi atau produk belum siap", () => {
    expect(planExperimentAction(exp(), act({ reservedByOthers: 23_000_000 }), NOW)).toMatchObject({ ok: false, status: 409, code: "FUNDS" });
    expect(planExperimentAction(exp({ materials: [{ id: "m", arm: "control", label: "A", adRef: null, note: null }] }), act(), NOW)).toMatchObject({ ok: false, code: "NO_AD_LINKED" });
    expect(planExperimentAction(exp({ materials: [] }), act(), NOW)).toMatchObject({ ok: false, code: "NO_MATERIAL" });
    expect(planExperimentAction(exp(), act({ readiness: "draft", stage: "draft" }), NOW)).toMatchObject({ ok: false, code: "PRODUCT_NOT_READY" });
    expect(planExperimentAction(exp(), act({ stage: "retired" }), NOW)).toMatchObject({ ok: false, code: "PRODUCT_RETIRED" });
  });
  it("dana tepat habis masih boleh; kurang satu rupiah ditolak", () => {
    expect(planExperimentAction(exp(), act({ budget: 2_000_000 }), NOW).ok).toBe(true);
    expect(planExperimentAction(exp(), act({ budget: 1_999_999 }), NOW)).toMatchObject({ ok: false, code: "FUNDS" });
  });
  it("jeda, lanjut dan peralihan yang tidak sah", () => {
    const running = exp({ status: "running", startsOn: "2026-12-01" });
    const paused = planExperimentAction(running, act({ action: "pause" }), NOW);
    expect(paused).toMatchObject({ ok: true, next: { status: "paused" } });
    expect(planExperimentAction(running, act({ action: "resume" }), NOW)).toMatchObject({ ok: false, code: "NOT_PAUSED" });
    expect(planExperimentAction(exp(), act({ action: "pause" }), NOW)).toMatchObject({ ok: false, code: "NOT_RUNNING" });
    expect(planExperimentAction(running, act({ action: "start" }), NOW)).toMatchObject({ ok: false, code: "NOT_DRAFT" });
  });
  it("conclude: butuh keputusan dan alasan; lolos ditahan oleh Meta tertunda dan bukti kurang", () => {
    const running = exp({ status: "running", startsOn: "2026-12-01" });
    expect(planExperimentAction(running, act({ action: "conclude", reason: "ok" }), NOW)).toMatchObject({ ok: false, code: "VERDICT" });
    expect(planExperimentAction(running, act({ action: "conclude", verdict: "stop" }), NOW)).toMatchObject({ ok: false, code: "REASON" });
    expect(planExperimentAction(running, act({ action: "conclude", verdict: "pass", reason: "CPA bagus", metaStale: true }), NOW)).toMatchObject({ ok: false, status: 409, code: "RECOMMENDATIONS_HELD" });
    expect(planExperimentAction(running, act({ action: "conclude", verdict: "pass", reason: "CPA bagus", evidenceMet: false }), NOW)).toMatchObject({ ok: false, code: "EVIDENCE_NOT_MET" });
    // keputusan selain lolos tetap boleh dicatat saat data tertunda
    const stop = planExperimentAction(running, act({ action: "conclude", verdict: "stop", reason: "Rugi melewati batas", metaStale: true, evidenceMet: false }), NOW);
    expect(stop).toMatchObject({ ok: true, next: { status: "concluded", verdict: "stop" } });
    if (stop.ok) expect(stop.next.decisions).toHaveLength(1);
    const pass = planExperimentAction(running, act({ action: "conclude", verdict: "pass", reason: "CPA di bawah target" }), NOW);
    expect(pass).toMatchObject({ ok: true, next: { verdict: "pass", verdictBy: "Mas Zen" } });
  });
  it("cancel butuh alasan dan tidak bisa untuk yang sudah tutup", () => {
    expect(planExperimentAction(exp(), act({ action: "cancel" }), NOW)).toMatchObject({ ok: false, code: "REASON" });
    expect(planExperimentAction(exp(), act({ action: "cancel", reason: "Produk ditunda" }), NOW)).toMatchObject({ ok: true, next: { status: "cancelled" } });
    expect(planExperimentAction(exp({ status: "concluded", verdict: "stop", verdictReason: "x" }), act({ action: "cancel", reason: "ulang" }), NOW)).toMatchObject({ ok: false, code: "ALREADY_CLOSED" });
  });
});

describe("planExperimentEdit", () => {
  it("draf bebas diubah", () => {
    const r = planExperimentEdit(exp(), { title: "Judul baru", spendCap: 3_000_000 }, NOW);
    expect(r).toMatchObject({ ok: true, next: { title: "Judul baru", spendCap: 3_000_000 } });
  });
  it("eksperimen berjalan mengunci hipotesis, variabel, jenis, pagu dan materi", () => {
    const running = exp({ status: "running", startsOn: "2026-12-01" });
    for (const edit of [{ hypothesis: "Hipotesis yang sudah diganti total." }, { variable: "Variabel baru" }, { kind: "offer" as const }, { spendCap: 9_000_000 }, { materials: [] }]) {
      expect(planExperimentEdit(running, edit, NOW)).toMatchObject({ ok: false, code: "FIELD_LOCKED" });
    }
    expect(planExperimentEdit(running, { lossLimit: 400_000, reviewOn: "2026-12-20", capacity: 100 }, NOW).ok).toBe(true);
  });
  it("selesai hanya menerima tinjauan; dibatalkan tidak menerima apa pun", () => {
    const done = exp({ status: "concluded", verdict: "pass", verdictReason: "bagus", startsOn: "2026-12-01" });
    expect(planExperimentEdit(done, { title: "Ganti" }, NOW)).toMatchObject({ ok: false, code: "CONCLUDED_LOCKED" });
    expect(planExperimentEdit(done, { reviewNote: "Hasil dua minggu kemudian stabil" }, NOW).ok).toBe(true);
    expect(planExperimentEdit(exp({ status: "cancelled" }), { reviewNote: "x" }, NOW)).toMatchObject({ ok: false, code: "CANCELLED" });
  });
  it("batas rugi tidak boleh melewati pagu saat diubah", () => {
    expect(planExperimentEdit(exp({ status: "running", startsOn: "2026-12-01" }), { lossLimit: 9_000_000 }, NOW)).toMatchObject({ ok: false, code: "LOSS_OVER_CAP" });
  });
});

describe("dana tes", () => {
  it("hanya eksperimen terbuka yang mengikat dana", () => {
    const f = fundsOf(24_000_000, [
      { status: "running", spendCap: 5_000_000 },
      { status: "paused", spendCap: 3_000_000 },
      { status: "draft", spendCap: 9_000_000 },
      { status: "concluded", spendCap: 4_000_000 },
      { status: "cancelled", spendCap: 1_000_000 },
    ]);
    expect(f).toEqual({ budget: 24_000_000, reserved: 8_000_000, available: 16_000_000 });
  });
  it("dana tersedia bisa negatif bila pagu diturunkan", () => {
    expect(fundsOf(1_000_000, [{ status: "running", spendCap: 3_000_000 }]).available).toBe(-2_000_000);
  });
});

describe("measureExperiment", () => {
  const orders = [
    { id: "NG1", day: 20, product: 0, amount: 100_000, ad: 0, status: "Lunas" as const },
    { id: "NG2", day: 21, product: 0, amount: 100_000, ad: 0, status: "Lunas" as const },
    { id: "NG3", day: 22, product: 0, amount: 100_000, ad: 1, status: "Lunas" as const },
    { id: "NG4", day: 22, product: 0, amount: 100_000, ad: 0, status: "Menunggu" as const },
    { id: "NG5", day: 10, product: 0, amount: 100_000, ad: 0, status: "Lunas" as const },
  ];
  const insights = [
    { day: 20, ad: 0, spend: 50_000, impressions: 1, linkClicks: 1 },
    { day: 21, ad: 0, spend: 50_000, impressions: 1, linkClicks: 1 },
    { day: 22, ad: 1, spend: 999_000, impressions: 1, linkClicks: 1 },
    { day: 5, ad: 0, spend: 777_000, impressions: 1, linkClicks: 1 },
  ];
  const base = { lossLimit: 10_000, capacity: null, minEvidence: { min_orders: 2, min_days: 2 }, verdictAt: null, endsOn: null };
  it("menghitung hanya iklan materi dalam jendela, hanya order lunas", () => {
    // indeks hari 0 = 16 Nov 2026, jadi hari 20 = 6 Des dan hari 21 = 7 Des
    const m = measureExperiment({ exp: { ...base, status: "running", startsOn: "2026-12-06" }, adIndexes: [0], orders, insights, today: "2026-12-07" });
    expect(m).toMatchObject({ days: 2, spend: 100_000, orders: 2, revenue: 200_000, loss: 0, evidenceMet: true });
  });
  it("belanja tanpa order menghasilkan rugi dan batas rugi tercapai", () => {
    const m = measureExperiment({ exp: { ...base, lossLimit: 50_000, status: "running", startsOn: "2026-12-08" }, adIndexes: [1], orders, insights, today: "2026-12-08" });
    expect(m.spend).toBe(999_000);
    expect(m.revenue).toBe(100_000);
    expect(m.loss).toBe(899_000);
    expect(m.lossReached).toBe(true);
  });
  it("draf, belum mulai atau di luar data tidak punya jendela", () => {
    expect(measureExperiment({ exp: { ...base, status: "draft", startsOn: null }, adIndexes: [0], orders, insights, today: "2026-12-15" }).window).toBeNull();
    expect(measureExperiment({ exp: { ...base, status: "running", startsOn: "2026-12-20" }, adIndexes: [0], orders, insights, today: "2026-12-15" }).window).toBeNull();
    expect(measureExperiment({ exp: { ...base, status: "running", startsOn: "2027-01-01" }, adIndexes: [0], orders, insights, today: "2027-01-02" }).window).toBeNull();
  });
  it("eksperimen selesai dibatasi tanggal keputusan", () => {
    const m = measureExperiment({ exp: { ...base, status: "concluded", startsOn: "2026-12-06", verdictAt: "2026-12-06T20:00:00+07:00" }, adIndexes: [0], orders, insights, today: "2026-12-15" });
    expect(m.days).toBe(1);
    expect(m.orders).toBe(1);
  });
});
