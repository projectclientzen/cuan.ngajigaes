import path from "node:path";
import fs from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { fontsReady, loginAs, restoreDemo } from "./helpers";

test.describe.configure({ mode: "serial" });
test.setTimeout(120_000);

const DIR = path.resolve(__dirname, "../../../bukti/P1");
const UKURAN = [
  { sufiks: "1440", width: 1440, height: 1120 },
  { sufiks: "390", width: 390, height: 844 },
];

async function ambil(page: Page, nama: string, siap: () => Promise<void>, sebelum?: (p: Page) => Promise<void>) {
  await fs.mkdir(DIR, { recursive: true });
  for (const u of UKURAN) {
    await page.setViewportSize({ width: u.width, height: u.height });
    if (sebelum) await sebelum(page);
    await siap();
    await fontsReady(page);
    await page.screenshot({ path: path.join(DIR, `${nama}-${u.sufiks}.png`), fullPage: true });
  }
}

test.describe("Bukti P1", () => {
  test.beforeEach(async ({ page }) => {
    await loginAs(page, "Pemilik");
    await restoreDemo(page.request);
  });
  test.afterEach(async ({ page }) => {
    await restoreDemo(page.request);
  });

  test("ringkasan", async ({ page }) => {
    await ambil(page, "ringkasan", () => expect(page.getByRole("link", { name: /Omzet lunas/ })).toContainText("Rp52.007.000"), (p) => p.goto("/ringkasan").then(() => undefined));
  });
  test("data", async ({ page }) => {
    await ambil(page, "data", () => expect(page.getByText("1–10 dari 523")).toBeVisible(), (p) => p.goto("/data?status=paid&from=2026-12-01&to=2026-12-15").then(() => undefined));
  });
  test("detail-order", async ({ page }) => {
    await ambil(page, "detail-order", () => expect(page.getByRole("heading", { level: 1 })).toContainText("NG15790"), (p) => p.goto("/data/NG15790").then(() => undefined));
  });
  test("iklan", async ({ page }) => {
    await ambil(page, "iklan", () => expect(page.getByRole("heading", { level: 1, name: "Performa iklan" })).toBeVisible(), (p) => p.goto("/iklan").then(() => undefined));
  });
  test("detail-iklan", async ({ page }) => {
    await ambil(page, "detail-iklan", () => expect(page.getByRole("heading", { level: 1, name: "Cerita Seorang Istri" })).toBeVisible(), (p) => p.goto("/iklan/AD-004").then(() => undefined));
  });
  test("target", async ({ page }) => {
    await ambil(page, "target", () => expect(page.getByRole("heading", { level: 1, name: "Target bulanan" })).toBeVisible(), (p) => p.goto("/target").then(() => undefined));
  });
  test("ubah-target", async ({ page }) => {
    await ambil(
      page,
      "ubah-target",
      async () => {
        const dialog = page.getByRole("dialog", { name: "Target Desember 2026" });
        await expect(dialog).toBeVisible();
        await expect(dialog.getByText("Rp7.993.000")).toBeVisible();
      },
      async (p) => {
        await p.goto("/target");
        await p.getByRole("button", { name: "Ubah target" }).click();
        await p.getByRole("dialog").getByLabel("Target omzet lunas (Rp)").fill("60000000");
      },
    );
  });
  test("pengaturan", async ({ page }) => {
    await ambil(page, "pengaturan", () => expect(page.getByRole("region", { name: "Integrasi data" })).toBeVisible(), (p) => p.goto("/pengaturan").then(() => undefined));
  });
  test("meta-tertunda", async ({ page }) => {
    await page.goto("/pengaturan");
    await page.getByRole("button", { name: "Simulasikan Meta tertunda" }).click();
    await ambil(page, "meta-tertunda", () => expect(page.getByText(/Biaya Meta terakhir 21\.30 WIB/)).toBeVisible(), (p) => p.goto("/ringkasan").then(() => undefined));
  });
  test("akses-ditolak", async ({ page }) => {
    await loginAs(page, "Pengamat");
    await ambil(page, "akses-ditolak", () => expect(page.getByText(/Akses dibatasi/).first()).toBeVisible(), (p) => p.goto("/data").then(() => undefined));
  });
});
