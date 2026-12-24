import { describe, expect, it } from "vitest";
import { classifyOrder, type TouchInput } from "@/domain/attribution";
import { parseAdsCsv } from "@/domain/csv-ads";
import { boundaryMatchesWib, computeMetaHealth, localDate, roundIdr, sumDecimalToIdr, tzOffsetMinutes, type MetaAccountSnapshot } from "@/domain/meta";
import { ConnectorDisabledError, safeMetaError } from "@/server/meta/errors";
import { HttpMetaReadClient, createMetaClientForConnection, freqOrNull } from "@/server/meta/http-client";
import { FakeMetaSource } from "@/server/meta/source";
import { paramsHash } from "@/server/meta/util";

describe("zona waktu akun vs WIB", () => {
  it("tanggal lokal akun berbeda dari WIB dan batas hari tidak sama", () => {
    const at = new Date("2026-12-16T03:00:00Z"); // 16 Des 10.00 WIB
    expect(localDate("Asia/Jakarta", at)).toBe("2026-12-16");
    expect(localDate("America/New_York", at)).toBe("2026-12-15");
    expect(tzOffsetMinutes("Asia/Jakarta", at)).toBe(420);
    expect(tzOffsetMinutes("America/New_York", at)).toBe(-300);
    expect(boundaryMatchesWib("Asia/Jakarta", at)).toBe(true);
    expect(boundaryMatchesWib("Asia/Singapore", at)).toBe(false);
    expect(boundaryMatchesWib("Zona/Tidak-Ada", at)).toBe(false);
  });
});

describe("uang: desimal presisi tetap, pembulatan sekali setelah agregasi (H09)", () => {
  it("jumlah pecahan dibulatkan setengah ke atas pada agregat, bukan per baris", () => {
    expect(sumDecimalToIdr(["0.4", "0.4", "0.4"])).toBe(1); // 1,2 -> 1 (per baris akan 0)
    expect(sumDecimalToIdr(["0.5"])).toBe(1);
    expect(sumDecimalToIdr(["203000", "120000.5000"])).toBe(323_001);
    expect(roundIdr(2.5)).toBe(3);
    expect(() => sumDecimalToIdr(["abc"])).toThrow();
  });
  it("contoh simulasi H09: spend 300.000, 20.000 impresi, 400 klik, 6 paid, omzet 600.000", () => {
    const spend = 300_000, impr = 20_000, clicks = 400, paid = 6, rev = 600_000;
    expect((clicks / impr) * 100).toBe(2);
    expect(spend / clicks).toBe(750);
    expect((1000 * spend) / impr).toBe(15_000);
    expect(spend / paid).toBe(50_000);
    expect(rev / spend).toBe(2);
  });
});

const acc = (o: Partial<MetaAccountSnapshot> = {}): MetaAccountSnapshot => ({
  accountExt: "1", currency: "IDR", timezoneName: "Asia/Jakarta", enabled: true, status: "ok",
  lastCompleteAt: new Date("2026-12-15T09:00:00+07:00"), lastPeriodCompleteAt: new Date("2026-12-15T09:00:00+07:00"),
  lastAttemptStatus: "succeeded", lastPeriodStatus: "succeeded", openProblem: false, ...o,
});
const T = (s: string) => new Date(s);

describe("kesehatan sinkron Meta", () => {
  it("sehat, terlambat >60 menit, parsial, akses gagal, reach gagal, akun tak sebanding", () => {
    expect(computeMetaHealth([acc()], T("2026-12-15T09:30:00+07:00"))).toMatchObject({ state: "live", holdRecommendations: false, provisionalCost: false });
    expect(computeMetaHealth([acc()], T("2026-12-15T10:01:00+07:00"))).toMatchObject({ state: "stale", reasons: ["META_STALE"], holdRecommendations: true });
    expect(computeMetaHealth([acc({ openProblem: true })], T("2026-12-15T09:10:00+07:00")).reasons).toContain("META_PARTIAL");
    const err = computeMetaHealth([acc({ status: "access_error" })], T("2026-12-15T09:10:00+07:00"));
    expect(err).toMatchObject({ state: "error", holdRecommendations: true, provisionalCost: true });
    const reach = computeMetaHealth([acc({ lastPeriodStatus: "failed" })], T("2026-12-15T09:10:00+07:00"));
    expect(reach).toMatchObject({ holdRecommendations: false, holdFatigue: true, provisionalCost: false });
    const usd = computeMetaHealth([acc({ currency: "USD" })], T("2026-12-15T09:10:00+07:00"));
    expect(usd.incomparableAccounts).toEqual(["1"]);
    expect(usd.holdRecommendations).toBe(true);
    expect(computeMetaHealth([acc({ lastCompleteAt: null, status: "pending_validation" })], T("2026-12-15T09:10:00+07:00")).state).toBe("pending_validation");
  });
});

const touch = (id: string, o: Partial<TouchInput>): TouchInput => ({ id, source: "meta_paid", evidenceKind: "click_id", matchStatus: "matched", adId: "ad-1", touchedAt: new Date("2026-12-15T08:00:00Z"), ...o });
const order = { orderedAt: new Date("2026-12-15T09:00:00Z"), paidAt: new Date("2026-12-15T09:05:00Z") };

describe("klasifikasi atribusi (satu kelas per order)", () => {
  it("klik terakhir menang; bantuan WA terpisah", () => {
    const c = classifyOrder(order, [touch("a", { adId: "ad-0", touchedAt: new Date("2026-12-14T08:00:00Z") }), touch("b", {}), touch("w", { source: "whatsapp", evidenceKind: "whatsapp_message", adId: null })]);
    expect(c).toMatchObject({ kind: "primary", adId: "ad-1", touchId: "b", assistTouchIds: ["w"] });
  });
  it("ambigu, tanpa bukti, UTM saja, organik, klik tanpa ID", () => {
    expect(classifyOrder(order, [touch("a", { adId: "x" }), touch("b", { adId: "y" })]).kind).toBe("ambiguous");
    expect(classifyOrder(order, []).kind).toBe("unmatched");
    // attr-2: UTM checkout yang menunjuk satu iklan mendapat kredit; yang tidak menunjuk iklan tetap tanpa kredit.
    expect(classifyOrder(order, [touch("u", { evidenceKind: "checkout_utm" })])).toMatchObject({ kind: "primary", adId: "ad-1", basis: "UTM_CHECKOUT_AD" });
    expect(classifyOrder(order, [touch("u", { evidenceKind: "checkout_utm", adId: null, matchStatus: "unmatched" })])).toMatchObject({ kind: "checkout_utm", adId: null });
    expect(classifyOrder(order, [touch("u", { evidenceKind: "checkout_utm", adId: null, matchStatus: "ambiguous" })])).toMatchObject({ kind: "ambiguous", adId: null, basis: "AMBIGUOUS_UTM" });
    expect(classifyOrder(order, [touch("u", { evidenceKind: "checkout_utm", touchedAt: new Date("2026-12-01T08:00:00Z") })])).toMatchObject({ kind: "checkout_utm", adId: null });
    expect(classifyOrder(order, [touch("o", { source: "organic", evidenceKind: "none", adId: null })]).kind).toBe("organic");
    expect(classifyOrder(order, [touch("n", { adId: null, matchStatus: "unmatched" })])).toMatchObject({ kind: "unmatched", basis: "CLICK_AD_ID_UNRESOLVED" });
  });
  it("klik setelah order atau di luar 7 hari tidak dihitung; bayar lewat 7 hari tidak dikreditkan", () => {
    expect(classifyOrder(order, [touch("late", { touchedAt: new Date("2026-12-15T09:30:00Z") })]).kind).toBe("unmatched");
    expect(classifyOrder(order, [touch("old", { touchedAt: new Date("2026-12-01T09:30:00Z") })]).kind).toBe("unmatched");
    expect(classifyOrder({ ...order, paidAt: new Date("2026-12-30T00:00:00Z") }, [touch("a", {})])).toMatchObject({ kind: "unmatched", basis: "PAYMENT_AFTER_WINDOW" });
  });
});

describe("parser CSV Ads Manager", () => {
  const head = "Ad ID,Day,Amount spent,Impressions,Link clicks";
  it("menerima baris valid dan memberi rentang", () => {
    const r = parseAdsCsv(`${head}\n123,2026-12-14,1000.5,10,2\n124,2026-12-15,500,,`, "IDR");
    expect(r.errors).toEqual([]);
    expect(r.rows).toHaveLength(2);
    expect(r.rows[1]).toMatchObject({ impressions: null, linkClicks: null });
    expect(r.range).toEqual({ from: "2026-12-14", to: "2026-12-15" });
  });
  it("menolak tanpa Ad ID, rumus, tanggal buruk, duplikat, mata uang beda", () => {
    expect(parseAdsCsv("Ad name,Day,Amount spent\nx,2026-12-14,1", "IDR").errors[0]).toMatch(/ID iklan/);
    expect(parseAdsCsv(`${head}\n1,2026-12-14,=1+1,1,1`, "IDR").errors[0]).toMatch(/belanja/);
    expect(parseAdsCsv(`${head}\n1,14/12/2026,1,1,1`, "IDR").errors[0]).toMatch(/tanggal/);
    expect(parseAdsCsv(`${head}\n1,2026-12-14,1,1,1\n1,2026-12-14,2,1,1`, "IDR").errors[0]).toMatch(/dua kali/);
    expect(parseAdsCsv("Ad ID,Day,Amount spent,Currency\n1,2026-12-14,1,USD", "IDR").errors[0]).toMatch(/mata uang/);
    expect(parseAdsCsv("x".repeat(1_100_000), "IDR").errors[0]).toMatch(/1 MB/);
  });
  it("sel berkutip dengan koma dan baris baru", () => {
    const r = parseAdsCsv('Ad ID,Day,Amount spent,Ad name\n9,2026-12-14,10,"Nama, dengan ""kutip"""', "IDR");
    expect(r.errors).toEqual([]);
  });
});

describe("klien HTTP Meta terkunci dan baca saja (H10), tanpa jaringan", () => {
  const base = { version: "v21.0", token: "TOKEN-RAHASIA-UJI", allowedAccounts: ["123"], enabled: true };
  it("tidak dapat dibuat bila konektor mati, versi tak terkunci atau token kosong", () => {
    expect(() => new HttpMetaReadClient({ ...base, enabled: false })).toThrow(ConnectorDisabledError);
    expect(() => new HttpMetaReadClient({ ...base, version: "latest" })).toThrow(ConnectorDisabledError);
    expect(() => new HttpMetaReadClient({ ...base, token: "" })).toThrow(ConnectorDisabledError);
    expect(() => createMetaClientForConnection({ id: "c", mode: "live", secret_ref: "env:X_TOKEN", capabilities: {} }, { mode: "test", connectorsEnabled: false }, () => new FakeMetaSource())).toThrow(ConnectorDisabledError);
    expect(() => createMetaClientForConnection({ id: "c", mode: "simulation", secret_ref: null, capabilities: {} }, { mode: "demo", connectorsEnabled: false }, () => new FakeMetaSource())).toThrow(ConnectorDisabledError);
  });
  it("hanya GET, token di header (bukan URL), akun di luar daftar ditolak sebelum permintaan", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchImpl = (async (url: URL, init: RequestInit) => {
      calls.push({ url: String(url), init });
      return new Response(JSON.stringify({ data: [{ ad_id: "9", ad_name: "A", adset_id: "8", adset_name: "S", campaign_id: "7", campaign_name: "C", date_start: "2026-12-15", spend: "10", impressions: "5", inline_link_clicks: "1" }] }), { status: 200 });
    }) as unknown as typeof fetch;
    const c = new HttpMetaReadClient({ ...base, fetchImpl });
    const r = await c.listDailyInsights({ accountExt: "123", since: "2026-12-15", until: "2026-12-15", cursor: null, limit: 10 });
    expect(r.rows[0]).toMatchObject({ adExt: "9", spend: "10", impressions: 5, linkClicks: 1 });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.init.method).toBe("GET");
    expect(calls[0]!.url).not.toContain("TOKEN-RAHASIA-UJI");
    expect(calls[0]!.url).toContain("/v21.0/act_123/insights");
    expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBe("Bearer TOKEN-RAHASIA-UJI");
    await expect(c.getAccountIdentity("999")).rejects.toMatchObject({ code: "ACCESS_DENIED" });
    expect(calls).toHaveLength(1);
  });
  it("401/403 jadi ACCESS_DENIED, 429 jadi RATE_LIMITED dengan Retry-After, galat tidak membocorkan token atau URL", async () => {
    const mk = (status: number, headers: Record<string, string> = {}) =>
      new HttpMetaReadClient({ ...base, fetchImpl: (async () => new Response("{}", { status, headers })) as unknown as typeof fetch });
    await expect(mk(403).getAccountIdentity("123")).rejects.toMatchObject({ code: "ACCESS_DENIED" });
    await expect(mk(429, { "retry-after": "7" }).getAccountIdentity("123")).rejects.toMatchObject({ code: "RATE_LIMITED", retryAfterMs: 7000 });
    const msg = safeMetaError(new Error("gagal https://graph.facebook.com/v21.0/act_1/insights?access_token=EAAB1234567890123456789012345 Bearer abc.def"));
    expect(msg).not.toMatch(/graph\.facebook|access_token=EAAB|abc\.def/);
  });
});

describe("normalisasi frequency dari Meta (temuan validasi live)", () => {
  it("5-6 desimal dibulatkan ke 4 desimal", () => {
    expect(freqOrNull("1.141288")).toBe("1.1413");
    expect(freqOrNull("1.11617")).toBe("1.1162");
  });
  it("nilai dengan 4 desimal atau kurang tetap (diformat 4 desimal)", () => {
    expect(freqOrNull("1.1234")).toBe("1.1234");
    expect(freqOrNull("1.5")).toBe("1.5000");
    expect(freqOrNull("1")).toBe("1.0000");
    expect(freqOrNull(2)).toBe("2.0000");
    expect(freqOrNull("0")).toBe("0.0000");
  });
  it("null, kosong, undefined, negatif, NaN, tak hingga menjadi null", () => {
    for (const v of [null, "", undefined, "-1.5", -0.1, "abc", NaN, Infinity, {}]) expect(freqOrNull(v)).toBeNull();
  });
  it("klien HTTP mengembalikan frequency ternormalisasi yang lolos format numeric(10,4)", async () => {
    const body = { data: [{ ad_id: "9", reach: "100", frequency: "1.141288" }, { ad_id: "10", reach: "50" }] };
    const c = new HttpMetaReadClient({ version: "v21.0", token: "T", allowedAccounts: ["123"], enabled: true, fetchImpl: (async () => new Response(JSON.stringify(body), { status: 200 })) as unknown as typeof fetch });
    const r = await c.listPeriodMetrics({ accountExt: "123", level: "ad", since: "2026-12-15", until: "2026-12-15", cursor: null, limit: 10 });
    expect(r.rows.map((x) => x.frequency)).toEqual(["1.1413", null]);
    expect(r.rows[0]!.frequency).toMatch(/^\d+(\.\d{1,4})?$/);
  });
});

describe("hash parameter", () => {
  it("kanonis: urutan kunci tidak memengaruhi", () => {
    expect(paramsHash({ a: 1, b: { c: 2, d: 3 } })).toBe(paramsHash({ b: { d: 3, c: 2 }, a: 1 }));
    expect(paramsHash({ a: 1 })).not.toBe(paramsHash({ a: 2 }));
  });
});
