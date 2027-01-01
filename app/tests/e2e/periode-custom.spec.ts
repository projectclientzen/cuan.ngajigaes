import { expect, test, type Page } from "@playwright/test";
import { loginAs, PERIODE_DEFAULT } from "./helpers";

const SHOT = process.env.PERIODE_SHOT;

async function buka(page: Page) {
  await page.getByRole("button", { name: PERIODE_DEFAULT }).click();
  const dialog = page.getByRole("dialog", { name: "Pilih periode" });
  await dialog.getByRole("button", { name: "Pilih tanggal" }).click();
  return dialog;
}

for (const [nama, width, height] of [["desktop", 1280, 800], ["ponsel", 390, 844]] as const) {
  test(`rentang pilihan sendiri di ${nama}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await loginAs(page);
    const dialog = await buka(page);
    const dari = dialog.getByLabel("Dari");
    const sampai = dialog.getByLabel("Sampai");
    await expect(dari).toHaveValue("2026-12-01");
    await expect(sampai).toHaveAttribute("max", "2026-12-15");

    await dari.fill("2026-12-10");
    await sampai.fill("2026-12-05");
    await dialog.getByRole("button", { name: "Terapkan" }).click();
    await expect(dialog.getByRole("alert")).toHaveText("Tanggal Dari tidak boleh setelah tanggal Sampai.");
    await expect(dari).toHaveAttribute("aria-invalid", "true");
    await expect(page).toHaveURL(/\/ringkasan$/);
    if (SHOT) await page.screenshot({ path: `${SHOT}/dialog-${nama}.png` });
    expect(await dialog.evaluate((d) => d.scrollWidth - d.clientWidth)).toBe(0);

    await dari.fill("2026-12-03");
    await sampai.fill("2026-12-07");
    const muat = page.waitForResponse((r) => r.url().includes("/api/v1/overview?from=2026-12-03&to=2026-12-07") && r.ok());
    await dialog.getByRole("button", { name: "Terapkan" }).click();
    await muat;
    await expect(dialog).toBeHidden();
    await expect(page).toHaveURL(/from=2026-12-03&to=2026-12-07/);
    await expect(page.getByRole("button", { name: "3 – 7 Des 2026" })).toBeVisible();
    await expect(page.locator("main")).toContainText(/Omzet lunas\s+Rp[\d.]+/, { useInnerText: true });

    // Dibuka lagi: isian mengikuti periode aktif.
    await page.getByRole("button", { name: "3 – 7 Des 2026" }).click();
    await expect(dialog.getByLabel("Dari")).toHaveValue("2026-12-03");
    await expect(dialog.getByLabel("Sampai")).toHaveValue("2026-12-07");
  });
}

test("semua layar berfilter periode menerima rentang pilihan sendiri", async ({ page }) => {
  await loginAs(page);
  for (const path of ["/ringkasan", "/keuangan", "/iklan", "/produk", "/di-luar-iklan", "/data"]) {
    const gagal: string[] = [];
    const catat = (r: { status(): number; url(): string }) => {
      if (r.status() >= 400 && r.url().includes("/api/")) gagal.push(`${r.status()} ${r.url()}`);
    };
    page.on("response", catat);
    await page.goto(`${path}?from=2026-12-03&to=2026-12-07`);
    await expect(page.getByRole("button", { name: "3 – 7 Des 2026" })).toBeVisible();
    await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
    page.off("response", catat);
    expect(gagal, path).toEqual([]);
  }
});
