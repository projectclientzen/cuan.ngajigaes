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
    // KPI ke-4 sekarang gross profit (keputusan MZ 23 Des 2026); tetap bergantung pada belanja Meta.
    await expect(page.getByRole("link", { name: /Gross profit/ }).getByText("Sementara")).toBeVisible();
    await expect(page.getByRole("link", { name: /Omzet lunas/ })).toContainText("Rp52.007.000");
    await expect(page.getByRole("link", { name: /Omzet lunas/ }).getByText("Sementara")).toHaveCount(0);

    await page.goto("/iklan/AD-004");
    await expect(page.getByRole("button", { name: "Catat keputusan" })).toBeDisabled();

    await page.goto("/pengaturan");
    await page.getByRole("button", { name: "Pulihkan simulasi Meta" }).click();
    await page.goto("/ringkasan");
    // Tunggu data termuat dulu. Tanpa ini hitungan 0 lolos saat halaman masih skeleton.
    await expect(page.getByRole("link", { name: /Omzet lunas/ })).toContainText("Rp52.007.000");
    await expect(page.getByText("Biaya Meta terakhir 21.30 WIB")).toHaveCount(0);
    // Meta pulih: kartu KPI tidak lagi berlabel Sementara dan tidak ada catatan grafik "Parsial".
    // Hari berjalan (15 Des menurut jam demo yang dibekukan) tetap Sementara di grafik sesuai F16, bukan karena Meta.
    for (const kpi of [/Belanja iklan/, /Gross profit/, /Omzet lunas/]) {
      await expect(page.getByRole("link", { name: kpi }).getByText("Sementara")).toHaveCount(0);
    }
    const note = page.getByTestId("chart-status-note");
    await expect(note).toContainText("hari berjalan belum tutup");
    await expect(note).not.toContainText("Parsial");
    await expect(note).not.toContainText("meta tertunda");
  });
});
