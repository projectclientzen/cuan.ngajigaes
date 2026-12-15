import { expect, test } from "@playwright/test";
import { loginAs, restoreDemo } from "./helpers";

test.describe.configure({ mode: "serial" });

test.describe("F01/F02 Performa iklan", () => {
  test.beforeEach(async ({ page }) => {
    await loginAs(page, "Pemilik");
  });
  test.afterEach(async ({ page }) => {
    await restoreDemo(page.request);
  });

  test("KPI Belanja iklan membuka /iklan dengan tiles kontrol", async ({ page }) => {
    await page.getByRole("link", { name: /Belanja iklan/ }).click();
    await expect(page).toHaveURL(/\/iklan/);
    await expect(page.getByRole("heading", { level: 1, name: "Performa iklan" })).toBeVisible();
    for (const t of ["Rp12.729.000", "438", "85 tanpa atribusi iklan", "Rp29.062", "3,43×"]) {
      await expect(page.getByText(t).first()).toBeVisible();
    }
  });

  test("tabel Performa per iklan: 6 iklan, AD-006 CPA —, AD-004 Cek materi", async ({ page }) => {
    await page.goto("/iklan");
    const panel = page.getByRole("region", { name: "Performa per iklan" });
    const tabel = panel.getByRole("table");
    await expect(tabel.getByRole("row")).toHaveCount(7);
    const baris006 = tabel.getByRole("row", { name: /Tanya Jawab Keluarga/ });
    await expect(baris006).toBeVisible();
    await expect(baris006).toContainText("—");
    await expect(tabel.getByRole("row", { name: /Cerita Seorang Istri/ })).toContainText("Cek materi");
  });

  test("klik baris membuka detail AD-004 dan keputusan tersimpan", async ({ page }) => {
    await page.goto("/iklan");
    await page.getByRole("row", { name: /Cerita Seorang Istri/ }).click();
    await expect(page).toHaveURL(/\/iklan\/AD-004$/);
    await expect(page.getByRole("heading", { level: 1, name: "Cerita Seorang Istri" })).toBeVisible();
    await page.getByRole("button", { name: "Catat keputusan" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText("Setuju")).toBeVisible();
    await expect(dialog.getByText("Tolak")).toBeVisible();
    await expect(dialog.getByText("Tunda")).toBeVisible();
    // alasan wajib
    await dialog.getByRole("button", { name: "Simpan keputusan" }).click();
    await expect(dialog).toBeVisible();
    await dialog.getByText("Tunda").click();
    await dialog.getByRole("textbox").fill("Tunggu data tiga hari lagi (uji otomatis)");
    await dialog.getByRole("button", { name: "Simpan keputusan" }).click();
    await expect(page.getByText("Keputusan tersimpan")).toBeVisible();
  });
});
