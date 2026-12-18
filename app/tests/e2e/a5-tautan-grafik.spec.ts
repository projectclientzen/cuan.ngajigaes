import fs from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { fontsReady, loginAs, restoreDemo } from "./helpers";

// A5: U07 tautan order hasil penawaran (kontak) dan F16 grafik sementara/parsial (Ringkasan dan Iklan), mode demo.
test.describe.configure({ mode: "serial" });
test.setTimeout(120_000);

const DIR = path.resolve(__dirname, "../../../bukti/faseA-iklan");
const SIZES = [
  { s: "1440", width: 1440, height: 1200 },
  { s: "390", width: 390, height: 900 },
];

async function shot(page: Page, url: string, name: string, ready: () => Promise<void>) {
  await fs.mkdir(DIR, { recursive: true });
  for (const u of SIZES) {
    await page.setViewportSize({ width: u.width, height: u.height });
    await page.goto(url);
    await ready();
    await fontsReady(page);
    await page.screenshot({ path: path.join(DIR, `${name}-${u.s}.png`), fullPage: true });
  }
  await page.setViewportSize({ width: 1440, height: 1200 });
}

interface Deal { id: string; kind: string; stage: string; link: { state: string; reason: string | null; candidates: string[] } | null }
async function findOfferDeal(page: Page, stage: string): Promise<{ contactId: string; deal: Deal }> {
  for (let cursor = 0; cursor < 480; cursor += 100) {
    const list = (await (await page.request.get(`/api/v1/contacts?limit=100&cursor=${cursor}`)).json()) as { items: { id: string }[] };
    for (const c of list.items) {
      const d = (await (await page.request.get(`/api/v1/contacts/${c.id}`)).json()) as { deals: Deal[] };
      const hit = d.deals.find((x) => x.kind === "cross_sell" && x.stage === stage);
      if (hit) return { contactId: c.id, deal: hit };
    }
  }
  throw new Error("peluang demo tidak ditemukan: " + stage);
}

test.afterAll(async ({ browser }) => {
  const page = await browser.newPage();
  await loginAs(page, "Pemilik");
  await restoreDemo(page.request);
  await page.request.post("/api/v1/demo/crm", { data: { action: "reset_clock" } });
  await page.close();
});

test.describe("F16 grafik sementara dan parsial", () => {
  test("Ringkasan: hari berjalan ditandai sementara di legenda, catatan, tabel dan aria-label titik", async ({ page }) => {
    await loginAs(page, "Pemilik");
    await restoreDemo(page.request);
    await page.goto("/ringkasan");
    const note = page.getByTestId("chart-status-note");
    await expect(note).toContainText("Sementara: 15 Des");
    await expect(note).toContainText("hari berjalan belum tutup");
    await expect(page.getByText("Sementara", { exact: true }).first()).toBeVisible(); // legenda
    await expect(page.getByRole("button", { name: /^15 Des, .*\(data sementara: Hari berjalan belum tutup/ })).toHaveCount(1);
    await expect(page.getByRole("button", { name: /^14 Des, / })).not.toHaveAttribute("aria-label", /data sementara/);
    await page.getByRole("button", { name: "Lihat tabel" }).click();
    const table = page.getByRole("region", { name: /Tabel tren omzet lunas/ });
    await expect(table.getByRole("columnheader", { name: "Status" })).toBeVisible();
    await expect(table.getByText("Sementara: Hari berjalan belum tutup")).toHaveCount(1);
    await expect(table.getByText("Final", { exact: true })).toHaveCount(14);
    await page.getByRole("button", { name: "Lihat grafik" }).click();
    await shot(page, "/ringkasan", "grafik-ringkasan-sementara", async () => {
      await page.getByTestId("chart-status-note").waitFor();
    });
  });

  test("Ringkasan: Meta tertunda membuat belanja iklan parsial, omzet tetap hanya sementara", async ({ page }) => {
    await loginAs(page, "Pemilik");
    expect((await page.request.post("/api/v1/demo/meta-stale", { data: { stale: true } })).ok()).toBe(true);
    await page.goto("/ringkasan?metric=ad_spend");
    const note = page.getByTestId("chart-status-note");
    await expect(note).toContainText("Parsial: 15 Des");
    await expect(note).toContainText("sinkron meta tertunda");
    await expect(page.getByRole("button", { name: /^15 Des, .*\(data parsial: Sinkron Meta tertunda/ })).toHaveCount(1);
    await shot(page, "/ringkasan?metric=ad_spend", "grafik-ringkasan-parsial", async () => {
      await page.getByTestId("chart-status-note").waitFor();
    });
    await page.goto("/ringkasan?metric=paid_revenue");
    await expect(page.getByTestId("chart-status-note")).toContainText("Sementara: 15 Des");
    await expect(page.getByTestId("chart-status-note")).not.toContainText("Parsial");
  });

  test("Iklan: grafik belanja harian menandai hari parsial saat Meta tertunda dan sementara saat normal", async ({ page }) => {
    await loginAs(page, "Pemilik");
    await restoreDemo(page.request);
    await page.goto("/iklan");
    const panel = page.getByRole("region", { name: "Belanja harian Meta" });
    await expect(panel.getByTestId("chart-status-note")).toContainText("Sementara: 15 Des");
    await page.request.post("/api/v1/demo/meta-stale", { data: { stale: true } });
    await page.goto("/iklan");
    await expect(panel.getByTestId("chart-status-note")).toContainText("Parsial: 15 Des");
    await expect(panel.getByTestId("chart-status-note")).toContainText("sinkron meta tertunda");
    await shot(page, "/iklan", "grafik-iklan-parsial", async () => {
      await page.getByRole("region", { name: "Belanja harian Meta" }).waitFor();
    });
    await restoreDemo(page.request);
  });

  test("Iklan: peran tanpa ads.read tidak melihat grafik belanja", async ({ page }) => {
    await loginAs(page, "Customer Service");
    const r = await page.request.get("/api/v1/ads/insights");
    expect(r.status()).toBe(403);
  });
});

test.describe("U07 tautan order hasil penawaran", () => {
  test("satu order tujuan lunas: tertaut, menang, nilai aktual tampil di detail kontak", async ({ page }) => {
    await loginAs(page, "Pemilik");
    await page.request.post("/api/v1/demo/crm", { data: { action: "reset_clock" } });
    const { contactId, deal } = await findOfferDeal(page, "ditawari");
    expect(deal.link).toBeNull();
    const r = await page.request.post("/api/v1/demo/crm", { data: { action: "simulate_order", deal_id: deal.id, count: 1 } });
    expect(r.ok()).toBe(true);
    await page.goto(`/kontak/${contactId}`);
    const link = page.getByTestId("deal-link");
    await expect(link).toContainText("Tertaut ke order tujuan SIM-TUJUAN");
    await expect(link).toContainText("terverifikasi");
    await expect(link).toContainText("nilai aktual Rp");
    await shot(page, `/kontak/${contactId}`, "tautan-order-tertaut", async () => {
      await page.getByTestId("deal-link").waitFor();
    });
  });

  test("dua order tujuan: ditandai perlu tinjau, tanpa atribusi", async ({ page }) => {
    await loginAs(page, "Pemilik");
    const { contactId, deal } = await findOfferDeal(page, "berminat");
    const r = await page.request.post("/api/v1/demo/crm", { data: { action: "simulate_order", deal_id: deal.id, count: 2 } });
    expect(r.ok()).toBe(true);
    await page.goto(`/kontak/${contactId}`);
    const link = page.getByTestId("deal-link").first();
    await expect(link).toContainText("Perlu tinjau: 2 kandidat order");
    await expect(link).toContainText("tanpa atribusi");
    await shot(page, `/kontak/${contactId}`, "tautan-order-ambigu", async () => {
      await page.getByTestId("deal-link").first().waitFor();
    });
  });

  test("simulasi pembelian ditolak untuk peran tanpa kontrol demo", async ({ page }) => {
    await loginAs(page, "Customer Service");
    const deniedRes = await page.request.post("/api/v1/demo/crm", { data: { action: "simulate_order", deal_id: "00000000-0000-4000-8000-000000000000", count: 1 } });
    expect([403, 404, 422]).toContain(deniedRes.status());
  });
});
