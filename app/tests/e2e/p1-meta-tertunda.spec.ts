import { expect, test } from "@playwright/test";
import { loginAs, restoreDemo } from "./helpers";

test.describe.configure({ mode: "serial" });

test.describe("Simulasi Meta terlambat", () => {
  test.beforeEach(async ({ page }) => {
    await loginAs(page, "Pemilik");
    await restoreDemo(page.request);
  });
  test.afterEach(async ({ page }) => {
    await restoreDemo(page.request);
  });

  test("Pengaturan menampilkan Integrasi data dengan tiga sumber", async ({ page }) => {
    await page.goto("/pengaturan");
    const kartu = page.getByRole("region", { name: "Integrasi data" });
    await expect(kartu).toBeVisible();
    for (const s of ["Scalev", "Meta Ads", "WooWa"]) await expect(kartu.getByText(s).first()).toBeVisible();
  });

  test("simulasi tertunda: pita, badge Sementara, omzet tetap, keputusan iklan nonaktif; pulihkan", async ({ page }) => {
    await page.goto("/pengaturan");
    await page.getByRole("button", { name: "Simulasikan Meta tertunda" }).click();
    await page.goto("/ringkasan");
    await expect(page.getByText("Biaya Meta terakhir 21.30 WIB. Laba sementara, saran iklan ditahan.")).toBeVisible();
    await expect(page.getByRole("link", { name: /Belanja iklan/ }).getByText("Sementara")).toBeVisible();
    await expect(page.getByRole("link", { name: /Laba operasional/ }).getByText("Sementara")).toBeVisible();
    await expect(page.getByRole("link", { name: /Omzet lunas/ })).toContainText("Rp52.007.000");
    await expect(page.getByRole("link", { name: /Omzet lunas/ }).getByText("Sementara")).toHaveCount(0);

    await page.goto("/iklan/AD-004");
    await expect(page.getByRole("button", { name: "Catat keputusan" })).toBeDisabled();

    await page.goto("/pengaturan");
    await page.getByRole("button", { name: "Pulihkan simulasi Meta" }).click();
    await page.goto("/ringkasan");
    await expect(page.getByText("Biaya Meta terakhir 21.30 WIB")).toHaveCount(0);
    await expect(page.getByText("Sementara")).toHaveCount(0);
  });
});
