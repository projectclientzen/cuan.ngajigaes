// Kontrak respons Meta nyata (tersamarkan) — fixture dari validasi live 2026-05-11..17.
// Memakai fetchImpl palsu yang membalas dengan isi fixture; tidak ada jaringan.
//  - ID akun/iklan/kampanye diganti angka sintetis, nama iklan diganti, tanpa token/URL paginasi.
//  - spend/impressions/klik dibaca persis seperti DAILY_FIELDS.
//  - frequency 6 desimal dari periode ternormalisasi (lihat meta-domain.test.ts).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { HttpMetaReadClient } from "../../src/server/meta/http-client";

const base = { version: "v21.0", token: "TOKEN-UJI", allowedAccounts: ["111"], enabled: true };
const load = (name: string) => JSON.parse(readFileSync(new URL(`../fixtures/meta/${name}`, import.meta.url), "utf8")) as { data: unknown[] };

/** fetchImpl palsu yang memeriksa: hanya GET, token di header, tanpa URL token. */
function makeFetch(body: unknown) {
  const seen: string[] = [];
  const impl = (async (url: URL, init: RequestInit) => {
    seen.push(`${init.method ?? "GET"} ${String(url)}`);
    if (!String(url).includes("/act_111")) throw new Error("akun di luar cakupan");
    return new Response(JSON.stringify(body), { status: 200 });
  }) as unknown as typeof fetch;
  return { impl, seen };
}

describe("fixture respons harian nyata (tersamarkan)", () => {
  it("baris harian dibaca: spend string, impressions/klik angka, tanpa URL/token", async () => {
    const fx = load("insights-daily-7hari.json");
    const { impl, seen } = makeFetch(fx);
    const c = new HttpMetaReadClient({ ...base, fetchImpl: impl });
    const r = await c.listDailyInsights({ accountExt: "111", since: "2026-05-11", until: "2026-05-17", cursor: null, limit: 500 });
    expect(r.rows.length).toBeGreaterThan(0);
    for (const row of r.rows) {
      expect(row.adExt).toMatch(/^\d+$/);          // ID iklan digit sintetis
      expect(row.spend).toMatch(/^\d+(\.\d{1,4})?$/); // spend string desimal
      expect(typeof row.impressions).toBe("number");
      expect(typeof row.linkClicks).toBe("number");
    }
    expect(seen[0]).toContain("GET");
    expect(seen[0]).not.toContain("TOKEN-UJI");       // token hanya header
    expect(seen[0]).not.toContain("access_token=");
    expect(seen[0]).not.toContain("graph.facebook.com/v25.0/act_"); // tidak ada URL paginasi nyata
    expect(seen[0]).not.toMatch(/act_\d{12,}/); // tidak ada ID akun asli di URL
  });

  it("kontrak: semua field DAILY_FIELDS ada di fixture, tidak ada nama asli", async () => {
    const fx = load("insights-daily-7hari.json");
    const row = fx.data[0] as Record<string, unknown>;
    for (const k of ["ad_id", "ad_name", "campaign_id", "date_start", "date_stop", "spend", "impressions", "inline_link_clicks"]) {
      expect(k in row).toBe(true);
    }
    const text = JSON.stringify(fx);
    // Nama iklan di fixture harus nama sintetis (bukan nama kampanye/iklan asli).
    expect(text).toContain("Iklan uji");
    // Pola umum: tidak boleh ada deret digit panjang (sepanjang ID akun/iklan) kecuali ID sintetis
    // yang memang terdaftar di fixture ini. Tidak ada ID asli yang ditulis di berkas tes.
    const sintetis = new Set<string>();
    for (const row of fx.data as Record<string, unknown>[]) {
      for (const k of ["ad_id", "campaign_id", "adset_id", "account_id"]) {
        const v = row[k];
        if (typeof v === "string") sintetis.add(v.replace(/^act_/, ""));
      }
    }
    const identitas = load("account-identity.json") as unknown as { id: string; account_id?: string };
    for (const v of [identitas.id, identitas.account_id]) if (typeof v === "string") sintetis.add(v.replace(/^act_/, ""));
    for (const deret of text.match(/\d{12,}/g) ?? []) {
      expect(sintetis.has(deret), `deret digit tak terdaftar di fixture: panjang ${deret.length}`).toBe(true);
    }
  });
});

describe("fixture respons periode nyata (tersamarkan)", () => {
  it("reach/frequency dibaca; frequency 6 desimal dinormalisasi 4 desimal", async () => {
    const fx = load("insights-period-7hari.json");
    const { impl } = makeFetch(fx);
    const c = new HttpMetaReadClient({ ...base, fetchImpl: impl });
    const r = await c.listPeriodMetrics({ accountExt: "111", level: "ad", since: "2026-05-11", until: "2026-05-17", cursor: null, limit: 10 });
    expect(r.rows.length).toBe(3);
    for (const row of r.rows) {
      if (row.frequency !== null) expect(row.frequency).toMatch(/^\d+(\.\d{1,4})?$/);
    }
    expect(r.rows.map((x) => x.frequency)).toEqual(["1.0000", "1.0496", "1.1355"]);
  });
});

describe("fixture identitas akun (tersamarkan)", () => {
  it("nama/mata uang/zona dibaca sesuai kontrak", async () => {
    const fx = load("account-identity.json") as unknown as { id: string; account_id: string; name: string; currency: string; timezone_name: string };
    const { impl } = makeFetch(fx);
    const c = new HttpMetaReadClient({ ...base, fetchImpl: impl });
    const ident = await c.getAccountIdentity("111");
    expect(ident).toMatchObject({ accountExt: "111", name: "Akun iklan uji", currency: "IDR", timezoneName: "Asia/Jakarta" });
  });
});
