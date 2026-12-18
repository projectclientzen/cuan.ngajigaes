import { expect, test } from "@playwright/test";
import { loginAs } from "./helpers";

// F15 lintas modul (P7): setiap rute utama tanpa scroll horizontal halaman pada 320, 390, 768, 1280 dan 1440 piksel.
// Pemeriksaan otomatis hanya mengukur scroll halaman; teks terpotong dan kegunaan kanvas diperiksa lewat tangkapan layar bukti per tahap.
const LEBAR = [320, 390, 768, 1280, 1440];
const RUTE = ["/ringkasan", "/keuangan", "/target", "/produk", "/iklan", "/iklan/AD-004", "/data", "/kontak", "/tugas", "/pipeline", "/broadcast", "/pengaturan"];

test.describe("F15 lintas modul", () => {
  test.describe.configure({ mode: "serial" });
  test.beforeEach(async ({ page }) => {
    await loginAs(page, "Pemilik");
  });
  for (const path of RUTE) {
    test(`${path}: tanpa scroll horizontal pada semua lebar`, async ({ page }) => {
      for (const w of LEBAR) {
        await page.setViewportSize({ width: w, height: 900 });
        await page.goto(path);
        await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
        await page.evaluate(() => document.fonts.ready.then(() => true));
        const { sw, iw } = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
        expect(sw, `${path} pada ${w}px`).toBeLessThanOrEqual(iw);
      }
    });
  }
  test("editor pipeline dan Pantau: tanpa scroll horizontal halaman pada 320, 390 dan 768", async ({ page }) => {
    const list = (await (await page.request.get("/api/v1/pipelines")).json()) as { pipelines?: { id: string }[]; items?: { id: string }[] };
    const id = (list.pipelines ?? list.items ?? [])[0]?.id;
    test.skip(!id, "tidak ada pipeline pada data demo");
    for (const w of [320, 390, 768]) {
      for (const sub of ["editor", "pantau"]) {
        await page.setViewportSize({ width: w, height: 900 });
        await page.goto(`/pipeline/${id}/${sub}`);
        await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
        const { sw, iw } = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
        expect(sw, `${sub} pada ${w}px`).toBeLessThanOrEqual(iw);
      }
    }
  });
});
