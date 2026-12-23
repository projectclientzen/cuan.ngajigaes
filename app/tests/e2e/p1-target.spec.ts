import { expect, test } from "@playwright/test";
import { loginAs, restoreDemo } from "./helpers";

test.describe.configure({ mode: "serial" });

test.describe("Target bulanan", () => {
  test.beforeEach(async ({ page }) => {
    await loginAs(page, "Pemilik");
    await restoreDemo(page.request);
  });
  test.afterEach(async ({ page }) => {
    await restoreDemo(page.request);
  });

  test("ubah target 60 juta: pratinjau, simpan, Kurang Rp7.993.000, ringkasan ikut", async ({ page }) => {
    await page.goto("/target");
    await expect(page.getByRole("heading", { level: 1, name: "Target bulanan" })).toBeVisible();
    await expect(page.getByText("Kurang Rp27.993.000").first()).toBeVisible();
    await page.getByRole("button", { name: "Ubah target" }).click();
    const dialog = page.getByRole("dialog", { name: "Target Desember 2026" });
    await expect(dialog).toBeVisible();
    await dialog.getByLabel("Target omzet lunas (Rp)").fill("60000000");
    await expect(dialog.getByText("Rp7.993.000")).toBeVisible();
    await dialog.getByRole("button", { name: "Simpan target" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText("Kurang Rp7.993.000").first()).toBeVisible();

    await page.goto("/ringkasan");
    await expect(page.getByText("Kurang Rp7.993.000").first()).toBeVisible();
    await expect(page.getByText("Kurang Rp27.993.000")).toHaveCount(0);
  });

  test("target Rp80 juta kembali setelah dipulihkan", async ({ page }) => {
    await page.goto("/ringkasan");
    await expect(page.getByText("Kurang Rp27.993.000").first()).toBeVisible();
    await expect(page.getByText("65,0%").first()).toBeVisible();
  });
});
