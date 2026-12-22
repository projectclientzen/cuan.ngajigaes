import { describe, expect, it, vi } from "vitest";
import { advance, buildGraph, initialToken, nextClockWib, sweepDecision } from "@/domain/pipeline/engine";
import { evalCondition } from "@/domain/pipeline/rules";
import { SCENARIO_IDS, simulate, firstWaitMinutes, type ScenarioId } from "@/domain/pipeline/simulate";
import { blankDefinition, buildTemplate, TEMPLATE_IDS } from "@/domain/pipeline/templates";
import type { Definition, Facts, Fact } from "@/domain/pipeline/types";
import { definitionSchema, hasErrors, validateDefinition } from "@/domain/pipeline/validate";

const SRC = "11111111-1111-4111-8111-111111111111";
const TGT = "22222222-2222-4222-8222-222222222222";

// Yang wajib diisi pemilik sebelum aktivasi: produk, dan jadwal untuk templat webinar.
const SCHEDULE: Record<string, string> = { tunggu_h1: "2026-12-20T10:00", tunggu_1jam: "2026-12-21T18:00", tunggu_usai: "2026-12-21T21:00" };
const full = (id: (typeof TEMPLATE_IDS)[number]): Definition => {
  const d = buildTemplate(id, { source_product_id: SRC, target_product_id: TGT });
  return { ...d, steps: d.steps.map((s) => (s.step_key in SCHEDULE && id === "aftersales_webinar" ? { ...s, config: { ...s.config, at: SCHEDULE[s.step_key]! } } : s)) };
};
const codes = (d: Definition) => validateDefinition(d).filter((i) => i.level === "error").map((i) => i.code);

describe("templat alur", () => {
  it.each(TEMPLATE_IDS)("%s valid bila produk dipilih dan lolos skema muatan", (id) => {
    const d = full(id);
    expect(definitionSchema.safeParse(d).success).toBe(true);
    expect(validateDefinition(d).filter((i) => i.level === "error")).toEqual([]);
  });

  it("templat webinar tanpa jadwal tetap draf: tiga blok jeda ditandai", () => {
    const d = buildTemplate("aftersales_webinar", { source_product_id: SRC });
    const flagged = validateDefinition(d).filter((i) => i.level === "error").map((i) => i.step_key);
    expect(flagged).toEqual(Object.keys(SCHEDULE));
  });

  it("templat upsell tanpa produk gagal validasi sampai produk dipilih (draf, bukan aktif)", () => {
    const d = buildTemplate("upsell");
    expect(hasErrors(validateDefinition(d))).toBe(true);
  });

  it("kanvas kosong hanya memuat pemicu dan belum bisa diaktifkan (tanpa akhir)", () => {
    expect(codes(blankDefinition())).toContain("NO_END");
  });
});

describe("validasi", () => {
  it("siklus ditolak dengan penanda blok", () => {
    const d = full("payment_reminder");
    // kirim -> tunggu membentuk siklus (tunggu -> cek_bayar -> cek_izin -> kirim -> tunggu)
    d.edges = d.edges.filter((e) => !(e.from === "kirim" && e.port === "next"));
    d.edges.push({ from: "kirim", to: "tunggu", port: "next" });
    const issues = validateDefinition(d).filter((i) => i.code === "CYCLE");
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.map((i) => i.step_key)).toContain("kirim");
  });

  it("cabang tanpa tujuan (port yes) ditandai pada blok kondisi", () => {
    const d = full("payment_reminder");
    d.edges = d.edges.filter((e) => !(e.from === "cek_bayar" && e.port === "yes"));
    const i = validateDefinition(d).find((x) => x.code === "PORT_EMPTY" && x.step_key === "cek_bayar");
    expect(i?.port).toBe("yes");
  });

  it("cabang tidak pasti wajib ditangani secara eksplisit", () => {
    const d = full("payment_reminder");
    d.edges = d.edges.filter((e) => !(e.from === "cek_izin" && e.port === "unknown"));
    const i = validateDefinition(d).find((x) => x.code === "PORT_EMPTY" && x.port === "unknown");
    expect(i?.step_key).toBe("cek_izin");
    expect(i?.message).toMatch(/Tidak pasti/);
  });

  it("blok pesan tanpa template ditolak", () => {
    const d = full("payment_reminder");
    const kirim = d.steps.find((s) => s.step_key === "kirim")!;
    kirim.config = { connection: "woowa", purpose: "payment_reminder", variables: {} };
    const i = validateDefinition(d).find((x) => x.code === "MESSAGE_NO_TEMPLATE");
    expect(i?.step_key).toBe("kirim");
  });

  it("template tidak ada, variabel kosong dan tujuan tidak cocok ditolak", () => {
    const d = full("payment_reminder");
    const kirim = d.steps.find((s) => s.step_key === "kirim")!;
    kirim.config = { ...kirim.config, template: { key: "tidak_ada", version: 1 } };
    expect(codes(d)).toContain("TEMPLATE_UNKNOWN");
    kirim.config = { ...kirim.config, template: { key: "pengingat_bayar", version: 1 }, variables: { nama: "contact.first_name" } };
    expect(codes(d)).toContain("VARIABLE_MISSING");
    kirim.config = { ...kirim.config, purpose: "checkout_recovery", variables: { nama: "contact.first_name", order: "order.external_id", nominal: "order.amount", tautan: "order.pay_url" } };
    expect(codes(d)).toContain("TEMPLATE_PURPOSE");
  });

  it("dua pemicu, blok yatim dan timer tanpa batas ditolak", () => {
    const d = full("payment_reminder");
    d.steps.push({ step_key: "pemicu_dua", kind: "trigger", label: "Pemicu lain", x: 0, y: 0, config: { event: "order.paid" } });
    d.steps.push({ step_key: "yatim", kind: "end", label: "Yatim", x: 0, y: 0, config: { outcome: "done" } });
    d.steps.find((s) => s.step_key === "tunggu")!.config = { mode: "duration", amount: 90, unit: "day", reference: "enter" };
    const c = codes(d);
    expect(c).toContain("MULTIPLE_TRIGGERS");
    expect(c).toContain("UNREACHABLE");
    expect(c).toContain("TIMER_UNBOUNDED");
  });

  it("tunggu kejadian wajib punya jalur tenggat dan tenggat terbatas", () => {
    const d = full("payment_reminder");
    const w = d.steps.find((s) => s.step_key === "tunggu")!;
    w.config = { mode: "event", event: "order.paid", timeout: { amount: 2, unit: "hour" } };
    d.edges = d.edges.filter((e) => e.from !== "tunggu");
    d.edges.push({ from: "tunggu", to: "cek_bayar", port: "event" });
    const i = validateDefinition(d).find((x) => x.code === "PORT_EMPTY" && x.port === "timeout");
    expect(i?.step_key).toBe("tunggu");
  });

  it("tahap menang tidak boleh diatur manual lewat blok tahap", () => {
    const d = full("payment_reminder");
    d.steps.push({ step_key: "menang", kind: "stage", label: "Menang", x: 0, y: 0, config: { stage: "menang" } });
    expect(codes(d)).toContain("CONFIG_INVALID");
  });

  it("kondisi menolak operator dan nilai yang tidak sah (bukan kode)", () => {
    const d = full("payment_reminder");
    d.steps.find((s) => s.step_key === "cek_bayar")!.config = { match: "all", rules: [{ field: "order.payment_status", op: "gte", value: "paid" }] };
    expect(codes(d)).toContain("CONFIG_INVALID");
    d.steps.find((s) => s.step_key === "cek_bayar")!.config = { match: "all", rules: [{ field: "order.payment_status", op: "eq", value: "process.exit(1)" }] };
    expect(codes(d)).toContain("CONFIG_INVALID");
  });

  it("muatan draf: step_key ganda, garis ke blok hilang dan port ganda ditolak di batas API", () => {
    const d = full("payment_reminder");
    expect(definitionSchema.safeParse({ ...d, steps: [...d.steps, d.steps[0]!] }).success).toBe(false);
    expect(definitionSchema.safeParse({ ...d, edges: [...d.edges, { from: "mulai", to: "hilang", port: "next" }] }).success).toBe(false);
    expect(definitionSchema.safeParse({ ...d, edges: [...d.edges, { from: "mulai", to: "selesai", port: "next" }] }).success).toBe(false);
  });
});

function facts(map: Record<string, Fact>): Facts {
  return { get: (f, a) => map[a ? `${f}:${a}` : f] ?? { state: "unknown", reason: "tidak ada" }, ref: () => null };
}

describe("aturan tiga nilai", () => {
  const rule = (field: string, op: string, value: unknown) => ({ field, op, value }) as never;
  const f = facts({ "order.payment_status": { state: "known", value: "paid" } });
  it("DAN: false mengalahkan unknown; unknown mengalahkan true", () => {
    expect(evalCondition({ match: "all", rules: [rule("order.payment_status", "eq", "unpaid"), rule("intent.status", "eq", "abandoned")] }, f)).toBe("false");
    expect(evalCondition({ match: "all", rules: [rule("order.payment_status", "eq", "paid"), rule("intent.status", "eq", "abandoned")] }, f)).toBe("unknown");
    expect(evalCondition({ match: "all", rules: [rule("order.payment_status", "eq", "paid")] }, f)).toBe("true");
  });
  it("ATAU: true mengalahkan unknown", () => {
    expect(evalCondition({ match: "any", rules: [rule("order.payment_status", "eq", "paid"), rule("intent.status", "eq", "abandoned")] }, f)).toBe("true");
    expect(evalCondition({ match: "any", rules: [rule("order.payment_status", "eq", "unpaid"), rule("intent.status", "eq", "abandoned")] }, f)).toBe("unknown");
  });
});

describe("jam WIB", () => {
  it("jam berikutnya selalu di masa depan", () => {
    expect(nextClockWib(new Date("2026-12-15T09:00:00+07:00"), "09:00").toISOString()).toBe("2026-12-16T02:00:00.000Z");
    expect(nextClockWib(new Date("2026-12-15T08:59:00+07:00"), "09:00").toISOString()).toBe("2026-12-15T02:00:00.000Z");
  });
});

describe("simulasi (jam virtual, tanpa efek keluar)", () => {
  const fetchSpy = vi.spyOn(globalThis, "fetch");
  const run = (d: Definition, id: ScenarioId) => simulate(d, id);

  it("baseline: pesan dicatat sebagai pratinjau dan jalur melewati blok pesan", () => {
    const r = run(full("payment_reminder"), "baseline");
    expect(r.final.status).toBe("done");
    expect(r.messages).toHaveLength(1);
    expect(r.messages[0]!.simulated).toBe(true);
    expect(r.messages[0]!.text).toContain("Nadia");
    expect(r.path.steps).toEqual(["mulai", "tunggu", "cek_bayar", "cek_izin", "kirim", "selesai"]);
    // pemicu -> tunggu 60 menit -> pesan pada menit 60
    expect(r.effects.find((e) => e.type === "message")!.minute).toBe(60);
  });

  it("lunas sebelum timer: tidak ada pesan, jeda diakhiri lebih awal, berakhir di Sudah lunas", () => {
    const r = run(full("payment_reminder"), "paid_before_timer");
    expect(r.messages).toHaveLength(0);
    expect(r.path.steps).toEqual(["mulai", "tunggu", "cek_bayar", "selesai_lunas"]);
    expect(r.final.step_key).toBe("selesai_lunas");
    expect(r.timeline.some((t) => /diakhiri lebih awal/.test(t.text))).toBe(true);
    const wake = r.timeline.find((t) => t.step_key === "tunggu" && t.reason === "WOKEN_PAID");
    expect(wake!.minute).toBeLessThan(60);
  });

  it("STOP saat menunggu: token dibatalkan seketika dengan alasan OPT_OUT", () => {
    const r = run(full("payment_reminder"), "stop");
    expect(r.messages).toHaveLength(0);
    expect(r.final.status).toBe("cancelled");
    expect(r.final.outcome).toBe("OPT_OUT");
    expect(r.final.step_key).toBe("tunggu");
  });

  it("tanpa izin: pengingat transaksional tidak dikirim bila izin dicabut; promosi tidak dikirim tanpa izin", () => {
    const r = run(full("checkout_recovery"), "no_consent");
    expect(r.messages).toHaveLength(0);
    expect(r.final.step_key).toBe("selesai_tanpa_pesan");
  });

  it("status tidak pasti: ditahan 3 kali (15 menit), lalu cabang tidak pasti membuat tugas CS", () => {
    const r = run(full("payment_reminder"), "status_unknown");
    const holds = r.timeline.filter((t) => t.type === "hold");
    expect(holds).toHaveLength(3);
    expect(r.messages).toHaveLength(0);
    expect(r.final.outcome).toBe("needs_cs");
    expect(r.effects.some((e) => e.type === "task")).toBe(true);
    // pemeriksaan ulang pada menit 60, 75, 90
    expect(holds.map((h) => h.minute)).toEqual([60, 75, 90]);
  });

  it("sudah memiliki produk tujuan: tidak ada penawaran dan tidak ada pesan promosi", () => {
    const r = run(full("upsell"), "already_owned");
    expect(r.messages).toHaveLength(0);
    expect(r.effects.some((e) => e.type === "offer")).toBe(false);
    expect(r.final.step_key).toBe("lewati");
  });

  it("belum memiliki produk tujuan: penawaran dan pesan dicatat", () => {
    const r = run(full("upsell"), "baseline");
    expect(r.effects.map((e) => e.type)).toEqual(["offer", "message"]);
    expect(r.final.status).toBe("done");
  });

  it("pembelian saat jeda: pesan tetap dibatalkan setelah dilanjutkan", () => {
    const r = run(full("payment_reminder"), "purchase_while_paused");
    expect(r.messages).toHaveLength(0);
    expect(["selesai_lunas", "kirim"]).toContain(r.final.step_key);
    expect(r.final.outcome === "PAID" || r.final.step_key === "selesai_lunas").toBe(true);
  });

  it("semua skenario di semua templat selesai tanpa panggilan keluar", () => {
    for (const id of TEMPLATE_IDS) {
      for (const sc of SCENARIO_IDS) {
        const r = run(full(id), sc);
        expect(r.outbound_calls).toBe(0);
        expect(r.clock).toBe("virtual");
        expect(["done", "cancelled", "waiting", "held"]).toContain(r.final.status);
      }
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("simulasi menyorot jalur dengan edge yang benar", () => {
    const r = run(full("payment_reminder"), "baseline");
    expect(r.path.edges).toContainEqual({ from: "cek_bayar", to: "cek_izin", port: "yes" });
    expect(r.path.edges).toContainEqual({ from: "kirim", to: "selesai", port: "next" });
  });
});

describe("versi: timer 60 -> 90 menit (U20)", () => {
  const v1 = full("payment_reminder");
  const v2: Definition = { ...v1, steps: v1.steps.map((s) => (s.step_key === "tunggu" ? { ...s, config: { ...s.config, amount: 90 } } : s)) };
  const unpaid = facts({ "order.payment_status": { state: "known", value: "unpaid" } });
  const startTokenAt = (def: Definition, at: Date) => advance(buildGraph(def), initialToken(buildGraph(def), at), { now: at, facts: unpaid, maxSteps: 5 }).token;

  it("peserta lama tetap 60 menit; peserta baru memakai 90 menit", () => {
    expect(firstWaitMinutes(v1)).toBe(60);
    expect(firstWaitMinutes(v2)).toBe("amount" in v2.steps[1]!.config ? 90 : 0);
    const t0 = new Date("2026-12-15T09:00:00+07:00");
    // order dibuat 09:00 pada acuan 'order_created' yang sama; diganti ke 'enter' agar tegas terhadap waktu masuk
    const lama = startTokenAt(v1, t0);
    const baru = startTokenAt(v2, new Date(t0.getTime() + 10 * 60_000));
    expect(lama.status).toBe("waiting");
    // acuan order_created = null di fakta uji, sehingga jatuh ke waktu masuk
    expect(lama.resumeAt!.getTime() - t0.getTime()).toBe(60 * 60_000);
    expect(baru.resumeAt!.getTime() - (t0.getTime() + 10 * 60_000)).toBe(90 * 60_000);
    // token lama tidak berubah oleh keberadaan v2: tetap pada resumeAt-nya
    expect(lama.resumeAt!.toISOString()).toBe("2026-12-15T03:00:00.000Z");
  });

  it("keduanya berhenti bila lunas sebelum pengingat", () => {
    const g1 = buildGraph(v1);
    const g2 = buildGraph(v2);
    const t0 = new Date("2026-12-15T09:00:00+07:00");
    const paid = facts({ "order.payment_status": { state: "known", value: "paid" }, "contact.marketing_consent": { state: "known", value: "granted" } });
    for (const [g, def] of [[g1, v1], [g2, v2]] as const) {
      const tok = startTokenAt(def, t0);
      const sw = sweepDecision(g, tok, paid, false);
      expect(sw.wake?.code).toBe("WOKEN_PAID");
      const r = advance(g, tok, { now: new Date(t0.getTime() + 20 * 60_000), facts: paid, wake: sw.wake });
      expect(r.effects.filter((e) => e.type === "message")).toHaveLength(0);
      expect(r.token.stepKey).toBe("selesai_lunas");
    }
  });
});

describe("pengingat webinar menurut waktu masuk", () => {
  // H-1 = 20 Des 10.00, 1 jam sebelum = 21 Des 13.00, usai = 21 Des 16.00 (WIB).
  const def = full("aftersales_webinar");
  const at: Record<string, string> = { tunggu_h1: "2026-12-20T10:00", tunggu_1jam: "2026-12-21T13:00", tunggu_usai: "2026-12-21T16:00" };
  const g = buildGraph({ ...def, steps: def.steps.map((s) => (at[s.step_key] ? { ...s, config: { ...s.config, at: at[s.step_key]! } } : s)) });
  const wib = (v: string) => new Date(`${v}:00+07:00`);
  const run = (token: ReturnType<typeof initialToken>, v: string) => advance(g, token, { now: wib(v), facts: facts({ "contact.marketing_consent": { state: "known", value: "granted" } }) });
  const enter = (v: string) => run(initialToken(g, wib(v)), v);
  const sent = (r: ReturnType<typeof run>) => r.effects.flatMap((e) => (e.type === "message" ? [e.stepKey] : []));
  const skipped = (r: ReturnType<typeof run>) => r.visits.filter((v) => v.result === "message_skipped").map((v) => [v.stepKey, v.reason]);

  it("masuk sebelum H-1: kedua pengingat keluar tepat waktu dengan batas kirim", () => {
    const start = enter("2026-12-19T09:00");
    expect(sent(start)).toEqual([]);
    const h1 = run(start.token, "2026-12-20T10:01");
    expect(h1.effects).toMatchObject([{ type: "message", stepKey: "ingat_h1", expiresAt: wib("2026-12-20T18:00") }]);
    const jam = run(h1.token, "2026-12-21T13:01");
    expect(jam.effects).toMatchObject([{ type: "message", stepKey: "ingat_1jam", expiresAt: wib("2026-12-21T13:45") }]);
  });

  it("masuk setelah jam H-1: hanya pengingat H-1 yang dilewati", () => {
    const r = enter("2026-12-20T11:00");
    expect(sent(r)).toEqual([]);
    expect(skipped(r)).toEqual([["ingat_h1", "PAST_TIME"]]);
    expect(r.token.stepKey).toBe("tunggu_1jam");
    expect(sent(run(r.token, "2026-12-21T13:01"))).toEqual(["ingat_1jam"]);
  });

  it("masuk setelah acara selesai: dua pengingat dilewati, langsung ke rekaman tanpa batas kirim", () => {
    const r = enter("2026-12-22T09:00");
    expect(skipped(r)).toEqual([["ingat_h1", "PAST_TIME"], ["ingat_1jam", "PAST_TIME"]]);
    expect(sent(r)).toEqual(["rekaman"]);
    expect(r.effects.find((e) => e.type === "message")).not.toHaveProperty("expiresAt");
  });

  it("worker terlambat melewati batas: pengingat dilewati, bukan dikirim basi", () => {
    const start = enter("2026-12-19T09:00");
    const r = run(start.token, "2026-12-21T16:30");
    expect(skipped(r).map((s) => s[0])).toEqual(["ingat_h1", "ingat_1jam"]);
    expect(sent(r)).toEqual(["rekaman"]);
  });
});
