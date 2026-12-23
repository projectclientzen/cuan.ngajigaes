import path from "node:path";
import fs from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { fontsReady, loginAs, restoreDemo } from "./helpers";

// Bukti visual P3 (mode demo). Hanya berjalan bila BUKTI_P3=1 agar suite biasa tidak menulis berkas.
test.skip(process.env.BUKTI_P3 !== "1", "Set BUKTI_P3=1 untuk menulis bukti/P3-keuangan");
test.describe.configure({ mode: "serial" });
test.setTimeout(120_000);

const DIR = path.resolve(__dirname, "../../../bukti/P3-keuangan");
const UKURAN = [
  { sufiks: "1440", width: 1440, height: 1120 },
  { sufiks: "390", width: 390, height: 844 },
];

async function ambil(page: Page, nama: string, url: string, siap: () => Promise<void>) {
  await fs.mkdir(DIR, { recursive: true });
  for (const u of UKURAN) {
    await page.setViewportSize({ width: u.width, height: u.height });
    await page.goto(url);
    await siap();
    await fontsReady(page);
    await page.screenshot({ path: path.join(DIR, `${nama}-${u.sufiks}.png`), fullPage: true });
  }
}

test.describe("Bukti P3 keuangan (demo)", () => {
  test.beforeEach(async ({ page }) => {
    await loginAs(page, "Pemilik");
    await restoreDemo(page.request);
  });
  test.afterEach(async ({ page }) => {
    await restoreDemo(page.request);
  });

  test("laba rugi", async ({ page }) => {
    await ambil(page, "keuangan", "/keuangan", () => expect(page.getByRole("region", { name: "Laba rugi" })).toContainText("Rp28.176.825"));
  });
  test("meta tertunda", async ({ page }) => {
    await page.request.post("/api/v1/demo/meta-stale", { data: { stale: true } });
    await ambil(page, "keuangan-meta-tertunda", "/keuangan", () => expect(page.getByText("Laba sementara").first()).toBeVisible());
  });
  test("biaya dan HPP", async ({ page }) => {
    await ambil(page, "keuangan-biaya", "/keuangan?tab=biaya", () => expect(page.getByRole("table", { name: "HPP per SKU" })).toContainText("Rp12.000"));
  });
  test("pencairan dan rekonsiliasi tanpa data", async ({ page }) => {
    await ambil(page, "keuangan-pencairan", "/keuangan?tab=pencairan", () => expect(page.getByText(/Dana tidak ditebak dari omzet/)).toBeVisible());
  });
  test("target", async ({ page }) => {
    await ambil(page, "target", "/target", () => expect(page.getByText("Kurang Rp27.993.000").first()).toBeVisible());
  });
  test("akses ditolak", async ({ page }) => {
    await loginAs(page, "Customer Service");
    await ambil(page, "keuangan-akses-ditolak", "/keuangan", () => expect(page.getByRole("heading", { name: "Akses dibatasi" })).toBeVisible());
  });
});
