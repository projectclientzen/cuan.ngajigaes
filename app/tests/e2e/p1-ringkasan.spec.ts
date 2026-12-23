import { expect, test } from "@playwright/test";
import { loginAs, PERIODE_DEFAULT } from "./helpers";

test.describe("F01 Ringkasan bisnis", () => {
  test.beforeEach(async ({ page }) => {
    await loginAs(page, "Pemilik");
  });

  test("judul, periode, ekspor dan empat KPI dengan angka kontrol", async ({ page }) => {
    await expect(page.getByRole("heading", { level: 1, name: "Ringkasan bisnis" })).toBeVisible();
    await expect(page.getByRole("button", { name: PERIODE_DEFAULT })).toBeVisible();
    await expect(page.getByRole("button", { name: "Ekspor" })).toBeVisible();
    const kpi: Array<[string, string]> = [
      ["Omzet lunas", "Rp52.007.000"],
      ["Order lunas", "523"],
      ["Belanja iklan", "Rp12.729.000"],
      // Keputusan MZ 23 Des 2026: KPI ke-4 = gross profit (omzet lunas − belanja Meta), menggantikan laba operasional.
      ["Gross profit", "Rp39.278.000"],
    ];
    for (const [label, nilai] of kpi) {
      const link = page.getByRole("link", { name: new RegExp(label) });
      await expect(link).toBeVisible();
      await expect(link).toContainText(nilai);
    }
    await expect(page.getByRole("link", { name: /Belanja iklan/ })).toContainText("ROAS 4,09×");
  });

  test("kartu Target Desember: 65,0% dan Kurang Rp27.993.000, ada tombol Ubah target", async ({ page }) => {
    const kartu = page.getByText("Target Desember").locator("xpath=ancestor::*[self::section or self::article or self::div][.//*[contains(text(),'65,0%')]][1]");
    await expect(kartu).toContainText("65,0%");
    await expect(kartu).toContainText("Kurang Rp27.993.000");
    await expect(kartu).not.toContainText("/ hari");
    await expect(page.getByRole("button", { name: "Ubah target" })).toBeVisible();
  });

  test("Produk terlaris: 365 Hari Bersama Al-Qur’an teratas Rp20.493.000", async ({ page }) => {
    const panel = page.getByRole("region", { name: "Produk terlaris" });
    await expect(panel).toBeVisible();
    await expect(panel).toContainText("365 Hari Bersama Al-Qur’an");
    await expect(panel).toContainText("Rp20.493.000");
    // baris pertama harus produk teratas
    await expect(panel.getByText(/Rp\d/).first()).toHaveText("Rp20.493.000");
  });

  test("panel Perlu perhatian tampil dengan isi", async ({ page }) => {
    const panel = page.getByRole("region", { name: "Perlu perhatian" });
    await expect(panel).toBeVisible();
    await expect(panel.getByRole("link").first()).toBeVisible();
  });

  test("Tren omzet lunas dapat dilihat sebagai tabel", async ({ page }) => {
    const panel = page.getByRole("region", { name: "Tren omzet lunas" });
    await expect(panel).toBeVisible();
    await panel.getByRole("button", { name: "Lihat tabel" }).click();
    const tabel = panel.getByRole("table");
    await expect(tabel).toBeVisible();
    // 15 hari + header
    await expect(tabel.getByRole("row")).toHaveCount(16);
  });

  test("ganti periode ke 9 – 15 Des 2026 mengubah KPI dan URL", async ({ page }) => {
    const sebelum = await page.getByRole("link", { name: /Omzet lunas/ }).innerText();
    await page.getByRole("button", { name: PERIODE_DEFAULT }).click();
    await page.getByRole("option", { name: "9 – 15 Des 2026" }).or(page.getByRole("button", { name: "9 – 15 Des 2026" })).or(page.getByText("9 – 15 Des 2026")).first().click();
    await expect(page).toHaveURL(/from=2026-12-09/);
    await expect(page.getByRole("button", { name: "9 – 15 Des 2026" })).toBeVisible();
    await expect(page.getByRole("link", { name: /Omzet lunas/ })).not.toHaveText(sebelum);
    await expect(page.getByRole("link", { name: /Omzet lunas/ })).not.toContainText("Rp52.007.000");
  });

  test("tetap sama setelah muat ulang", async ({ page }) => {
    await page.reload();
    await expect(page.getByRole("link", { name: /Omzet lunas/ })).toContainText("Rp52.007.000");
  });
});
