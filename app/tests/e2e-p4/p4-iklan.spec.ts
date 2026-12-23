// P4 · /iklan dari PostgreSQL (APP_MODE=test): angka P1 tetap sama, status sinkron, tingkat laporan, atribusi,
// Meta tertunda dan akses gagal dari status sinkron NYATA di basis data (bukan hanya skenario demo).
import { readFileSync } from "node:fs";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { Pool } from "pg";

const creds = JSON.parse(readFileSync(".pgdata/seed-credentials.json", "utf8")) as Record<string, string>;
const dbUrl = process.env.DATABASE_URL ?? readFileSync(".pgdata/database-url", "utf8").trim();
const pool = new Pool({ connectionString: dbUrl, max: 2 });
const SHOT = "../bukti/P4";

test.describe.configure({ mode: "default" });
test.afterAll(async () => {
  await resetMeta();
  await pool.end();
});

async function resetMeta() {
  await pool.query("update ad_accounts set status = 'ok', access_error = null, last_complete_at = '2026-12-15T16:30:00Z', last_attempt_status = 'succeeded', last_period_status = 'succeeded', last_period_complete_at = '2026-12-15T16:30:00Z' where account_ext = '1200000001'");
  await pool.query("update connections set status = 'live' where provider = 'meta' and external_account = 'sim-store-demo'");
}

async function login(request: APIRequestContext, who = "owner@ngajigaes.test") {
  const r = await request.post("/api/v1/session", { data: { login: who, password: creds[who] } });
  expect(r.ok()).toBeTruthy();
  // Sesi pemilik harus lolos authenticator (R-48); ditandai lolos tetapi tidak segar.
  await pool.query("update auth_sessions set mfa_verified_at = now() - interval '1 day' where mfa_verified_at is null and revoked_at is null and user_id in (select id from users where login = $1)", [who]);
}

async function open(page: Page, who?: string) {
  await login(page.request, who);
  await page.goto("/iklan");
  await expect(page.getByRole("heading", { level: 1, name: "Performa iklan" })).toBeVisible();
}

test.beforeEach(async () => {
  await resetMeta();
});

test.describe("F05–F07 /iklan dari PostgreSQL", () => {
  test("angka kontrol P1 tetap sama dan status sinkron lengkap", async ({ page }) => {
    await open(page);
    for (const t of ["Rp12.729.000", "438", "85 tanpa atribusi iklan", "Rp29.062", "3,43×"]) {
      await expect(page.getByText(t).first()).toBeVisible();
    }
    const sync = page.getByRole("region", { name: "Status sinkron Meta" });
    await expect(sync).toContainText("Biaya harian");
    await expect(sync.getByText("Lengkap", { exact: true })).toHaveCount(2);
    await expect(sync).toContainText("23.30 WIB");
    const tabel = page.getByRole("region", { name: "Performa per iklan" }).getByRole("table");
    await expect(tabel.getByRole("row")).toHaveCount(7);
    await expect(tabel.getByRole("row", { name: /Tanya Jawab Keluarga/ })).toContainText("—"); // AD-006 CPA kosong
    await expect(tabel.getByRole("row", { name: /Cerita Seorang Istri/ })).toContainText("Fatigue");
    await expect(page.getByRole("region", { name: "Cakupan atribusi" })).toBeVisible();
    await page.screenshot({ path: `${SHOT}/iklan-1440.png`, fullPage: true });
  });

  test("pemisahan atribusi: teratribusi, belum cocok, UTM saja, organik dan bantuan WhatsApp tidak menambah omzet", async ({ page }) => {
    await open(page);
    const att = page.getByRole("region", { name: "Cakupan atribusi" });
    for (const l of ["Teratribusi", "Belum cocok", "Ambigu", "UTM checkout saja", "Organik", "Dibantu WhatsApp"]) await expect(att).toContainText(l);
    const api = (await (await page.request.get("/api/v1/ads/insights?from=2026-12-01&to=2026-12-15")).json()) as {
      attribution: { attributed: number; unmatched: number; ambiguous: number; checkout_utm_only: number; organic: number; whatsapp_assisted: number; whatsapp_assisted_revenue: string };
      unattributed_orders: number;
    };
    // 523 order lunas = 438 + 85 tanpa atribusi iklan; 85 = 83 belum cocok + 1 UTM saja + 1 organik
    expect(api.attribution).toMatchObject({ attributed: 438, ambiguous: 0, checkout_utm_only: 1, organic: 1, whatsapp_assisted: 2 });
    expect(api.attribution.unmatched).toBe(83);
    expect(api.unattributed_orders).toBe(85);
    expect(Number(api.attribution.whatsapp_assisted_revenue)).toBeGreaterThan(0);
    await expect(att.getByText("438", { exact: true })).toBeVisible();
    // omzet bisnis tetap 52.007.000 (kredit dan bantuan tidak menambah)
    const res = await page.request.get("/api/v1/overview?from=2026-12-01&to=2026-12-15");
    const body = (await res.json()) as { metrics: { paid_revenue: { value: string } } };
    expect(body.metrics.paid_revenue.value).toBe("52007000");
  });

  test("tingkat berganti: belanja total sama, reach diambil langsung dan tidak dijumlahkan (U26, F07)", async ({ page }) => {
    await open(page);
    const total = await (await page.request.get("/api/v1/ads/insights?from=2026-12-01&to=2026-12-15")).json();
    const rows: Record<string, { rows: { spend: string; reach: number | null }[]; summary: { spend: string } }> = {};
    for (const level of ["account", "campaign", "adset", "ad"]) {
      rows[level] = await (await page.request.get(`/api/v1/ads/insights?from=2026-12-01&to=2026-12-15&level=${level}`)).json();
      expect(rows[level]!.summary.spend).toBe(total.summary.spend);
      expect(rows[level]!.rows.reduce((s, r) => s + Number(r.spend), 0)).toBe(Number(total.summary.spend));
    }
    expect(rows.account!.rows).toHaveLength(1);
    expect(rows.campaign!.rows).toHaveLength(5);
    const reachAd = rows.ad!.rows.reduce((s, r) => s + (r.reach ?? 0), 0);
    expect(rows.account!.rows[0]!.reach!).toBeLessThan(reachAd); // reach akun bukan jumlah reach iklan
    expect(rows.campaign!.rows.every((r) => r.reach !== null)).toBe(true);

    await page.getByRole("tab", { name: "Kampanye" }).click();
    await expect(page).toHaveURL(/level=campaign/);
    const tabel = page.getByRole("region", { name: "Performa per kampanye" }).getByRole("table");
    await expect(tabel.getByRole("row")).toHaveCount(6);
    await expect(page.getByText("Rp12.729.000").first()).toBeVisible();
    await page.screenshot({ path: `${SHOT}/iklan-kampanye-1440.png`, fullPage: true });
    // rentang yang reach-nya belum diambil: dilaporkan belum diambil, bukan dijumlahkan dari harian
    await page.goto("/iklan?from=2026-12-09&to=2026-12-15");
    await expect(page.getByRole("region", { name: "Status sinkron Meta" })).toContainText("Belum diambil");
  });

  test("U27: atribusi ambigu menahan saran per iklan dan jumlah tanpa atribusi terlihat", async ({ page }) => {
    await login(page.request);
    // 16 Nov–15 Des memuat order ambigu seed (iklan AD-001 dan AD-002)
    const r = (await (await page.request.get("/api/v1/ads/insights?from=2026-11-16&to=2026-12-15")).json()) as {
      attribution: { ambiguous: number };
      rows: { id: string; evaluation: string; note?: string }[];
    };
    expect(r.attribution.ambiguous).toBe(1);
    expect(r.rows.find((x) => x.id === "AD-001")?.evaluation).toBe("held");
    expect(r.rows.find((x) => x.id === "AD-002")?.evaluation).toBe("held");
    expect(r.rows.find((x) => x.id === "AD-001")?.note).toContain("ambigu");
  });
});

test.describe("F06/U23 Meta tertunda dan akses gagal dari status sinkron nyata", () => {
  test("lewat 60 menit tanpa sinkron lengkap: pita, laba sementara dan keputusan ditahan; omzet tetap", async ({ page }) => {
    // jam simulasi 15 Des 23.59 WIB; sinkron lengkap terakhir 20.00 WIB
    await pool.query("update ad_accounts set last_complete_at = '2026-12-15T13:00:00Z' where account_ext = '1200000001'");
    await login(page.request);
    await page.goto("/iklan");
    await expect(page.getByText("Biaya Meta terakhir 20.00 WIB. Laba sementara, saran iklan ditahan.")).toBeVisible();
    await expect(page.getByRole("region", { name: "Status sinkron Meta" })).toContainText("Saran iklan ditahan");
    await page.screenshot({ path: `${SHOT}/meta-tertunda-1440.png`, fullPage: true });
    const ov = (await (await page.request.get("/api/v1/overview")).json()) as {
      metrics: { paid_revenue: { value: string; state: string }; operating_profit: { state: string } };
      recommendations: { enabled: boolean; reasons: string[] };
    };
    expect(ov.metrics.paid_revenue.value).toBe("52007000");
    expect(ov.metrics.paid_revenue.state).toBe("complete");
    expect(ov.metrics.operating_profit.state).toBe("stale");
    expect(ov.recommendations).toEqual({ enabled: false, reasons: ["META_STALE"] });
    const dec = await page.request.post("/api/v1/decisions", {
      headers: { "Idempotency-Key": "p4-e2e-held-0001" },
      data: { ad_id: "AD-004", choice: "defer", reason: "uji penahanan saran" },
    });
    expect(dec.status()).toBe(409);
    expect(((await dec.json()) as { error: { code: string } }).error.code).toBe("RECOMMENDATIONS_HELD");
  });

  test("akses Meta gagal: status error, saran ditahan, snapshot terakhir tetap tampil", async ({ page }) => {
    await pool.query("update ad_accounts set status = 'access_error', access_error = 'ACCESS_DENIED', last_attempt_status = 'failed' where account_ext = '1200000001'");
    await login(page.request);
    await page.goto("/iklan");
    await expect(page.getByText(/Biaya Meta terakhir 23.30 WIB/)).toBeVisible();
    await expect(page.getByRole("region", { name: "Status sinkron Meta" })).toContainText("Akses Meta gagal atau dicabut");
    await expect(page.getByText("Rp12.729.000").first()).toBeVisible(); // snapshot lengkap terakhir
    const integ = (await (await page.request.get("/api/v1/integrations")).json()) as { integrations: { key: string; status: string }[] };
    expect(integ.integrations.find((i) => i.key === "meta")?.status).toBe("error");
    await page.screenshot({ path: `${SHOT}/akses-meta-gagal-1440.png`, fullPage: true });
  });

  test("reach/frequency gagal saja: hanya penilaian fatigue yang ditahan", async ({ page }) => {
    await pool.query("update ad_accounts set last_period_status = 'failed' where account_ext = '1200000001'");
    await login(page.request);
    const r = (await (await page.request.get("/api/v1/ads/insights")).json()) as { recommendations: { enabled: boolean }; rows: { id: string; evaluation: string }[] };
    expect(r.recommendations.enabled).toBe(true);
    expect(r.rows.find((x) => x.id === "AD-004")?.evaluation).toBe("held"); // fatigue ditahan
    expect(r.rows.find((x) => x.id === "AD-001")?.evaluation).toBe("held"); // penilaian ok/watch juga bergantung pada frekuensi
  });
});

test.describe("responsif ponsel", () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test("390 px: tanpa scroll horizontal; panel sinkron dan atribusi terbaca", async ({ page }) => {
    await open(page);
    await expect(page.getByRole("region", { name: "Status sinkron Meta" })).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    await page.screenshot({ path: `${SHOT}/iklan-390.png`, fullPage: true });
    await pool.query("update ad_accounts set last_complete_at = '2026-12-15T13:00:00Z' where account_ext = '1200000001'");
    await page.reload();
    await expect(page.getByText(/Biaya Meta terakhir 20.00 WIB/)).toBeVisible();
    await page.screenshot({ path: `${SHOT}/meta-tertunda-390.png`, fullPage: true });
  });
});
