import fs from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { fontsReady, loginAs, restoreDemo } from "./helpers";

test.describe.configure({ mode: "serial" });
test.setTimeout(120_000);

const DIR = path.resolve(__dirname, "../../../bukti/P3-produk");
const UKURAN = [
  { sufiks: "1440", width: 1440, height: 1120 },
  { sufiks: "390", width: 390, height: 844 },
];

async function ambil(page: Page, nama: string, buka: string, siap: () => Promise<void>, sebelum?: (p: Page) => Promise<void>) {
  await fs.mkdir(DIR, { recursive: true });
  for (const u of UKURAN) {
    await page.setViewportSize({ width: u.width, height: u.height });
    await page.goto(buka);
    await siap();
    if (sebelum) await sebelum(page);
    await fontsReady(page);
    await page.screenshot({ path: path.join(DIR, `${nama}-${u.sufiks}.png`), fullPage: true });
  }
}

test.describe("Bukti P3 produk dan eksperimen", () => {
  test.beforeEach(async ({ page }) => {
    await loginAs(page, "Pemilik");
    await page.request.post("/api/v1/demo/produk-reset", { data: {} });
    await restoreDemo(page.request);
  });
  test.afterEach(async ({ page }) => {
    await page.request.post("/api/v1/demo/produk-reset", { data: {} });
    await restoreDemo(page.request);
  });

  test("daftar produk", async ({ page }) => {
    await ambil(page, "produk", "/produk", () => expect(page.getByRole("row", { name: /Fiqih Thaharah/ })).toBeVisible());
  });
  test("tab diuji (produk aktif ikut tampil)", async ({ page }) => {
    await ambil(page, "produk-diuji", "/produk?tab=testing", () => expect(page.getByRole("row", { name: /Fiqih Thaharah/ })).toBeVisible());
  });
  test("detail produk bundel", async ({ page }) => {
    await ambil(page, "produk-detail", "/produk/product-2", () => expect(page.getByRole("region", { name: "Bundel" }).getByText("Jurnal Syukur Harian")).toBeVisible());
  });
  test("detail produk aktif sedang diuji", async ({ page }) => {
    await ambil(page, "produk-detail-diuji", "/produk/product-1", () => expect(page.getByText("Tes berjalan").first()).toBeVisible());
  });
  test("ubah produk", async ({ page }) => {
    await ambil(page, "produk-ubah", "/produk/product-2", () => expect(page.getByRole("button", { name: "Ubah produk" })).toBeVisible(), async (p) => {
      await p.getByRole("button", { name: "Ubah produk" }).click();
      await expect(p.getByRole("dialog")).toBeVisible();
    });
  });
  test("eksperimen berjalan", async ({ page }) => {
    await ambil(page, "eksperimen", "/eksperimen/EXP-001", () => expect(page.getByText("Hook istri melawan hook suami").first()).toBeVisible());
  });
  test("eksperimen draf dengan tindakan ditahan", async ({ page }) => {
    await ambil(page, "eksperimen-draf", "/eksperimen/EXP-005", () => expect(page.getByText(/Mulai ditahan/)).toBeVisible());
  });
  test("eksperimen selesai", async ({ page }) => {
    await ambil(page, "eksperimen-selesai", "/eksperimen/EXP-004", () => expect(page.getByText("Lolos").first()).toBeVisible());
  });
  test("eksperimen saat Meta tertunda", async ({ page }) => {
    await page.request.post("/api/v1/demo/meta-stale", { data: { stale: true } });
    await ambil(page, "eksperimen-meta-tertunda", "/eksperimen/EXP-001", () => expect(page.getByText("Sementara", { exact: true }).first()).toBeVisible());
  });
  test("simpulkan eksperimen", async ({ page }) => {
    await ambil(page, "eksperimen-simpulkan", "/eksperimen/EXP-001", () => expect(page.getByRole("button", { name: "Simpulkan" })).toBeVisible(), async (p) => {
      await p.getByRole("button", { name: "Simpulkan" }).click();
      await expect(p.getByRole("dialog", { name: "Simpulkan eksperimen" })).toBeVisible();
    });
  });
});
