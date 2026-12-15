import { expect, test } from "@playwright/test";
import { loginAs } from "./helpers";

const LEBAR = [320, 390, 768, 1024, 1280, 1440];
const HALAMAN = ["/ringkasan", "/iklan", "/data", "/target"];

test.describe("F15 Responsif", () => {
  test.beforeEach(async ({ page }) => {
    await loginAs(page, "Pemilik");
  });

  for (const w of LEBAR) {
    for (const path of HALAMAN) {
      test(`${path} tanpa scroll horizontal pada ${w}px`, async ({ page }) => {
        await page.setViewportSize({ width: w, height: 900 });
        await page.goto(path);
        await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
        await page.evaluate(() => document.fonts.ready.then(() => true));
        const { sw, iw } = await page.evaluate(() => ({
          sw: document.documentElement.scrollWidth,
          iw: window.innerWidth,
        }));
        expect(sw).toBeLessThanOrEqual(iw);
      });
    }
  }

  for (const w of [320, 390, 768, 1024]) {
    test(`menu dibuka lewat Buka menu dan Escape menutup pada ${w}px`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: 900 });
      await page.goto("/ringkasan");
      const nav = page.getByRole("complementary", { name: "Navigasi utama" });
      await page.getByRole("button", { name: "Buka menu" }).click();
      await expect(nav.getByRole("link", { name: "Ringkasan" })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(nav.getByRole("link", { name: "Ringkasan" })).toBeHidden();
    });
  }
});
