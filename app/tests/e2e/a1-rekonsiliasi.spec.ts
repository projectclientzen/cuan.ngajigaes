import fs from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { fontsReady, loginAs } from "./helpers";

// A1: rekonsiliasi Meta 7 hari tutup (H02, U25) pada mode demo. Alur: keuangan membuat, pemilik meninjau, label laporan lengkap mengikuti.
test.describe.configure({ mode: "serial" });
test.setTimeout(120_000);

const DIR = path.resolve(__dirname, "../../../bukti/faseA-iklan");
const SIZES = [
  { s: "1440", width: 1440, height: 1200 },
  { s: "390", width: 390, height: 900 },
];

async function appTotals(page: Page) {
  const r = (await (await page.request.get("/api/v1/ads/insights?from=2026-12-08&to=2026-12-14")).json()) as {
    summary: { spend: string };
    rows: { impressions: number; link_clicks: number }[];
  };
  return { spend: r.summary.spend, impressions: r.rows.reduce((n, x) => n + x.impressions, 0), clicks: r.rows.reduce((n, x) => n + x.link_clicks, 0) };
}

async function resetAsOwner(page: Page) {
  await loginAs(page, "Pemilik");
  expect((await page.request.post("/api/v1/demo/rekonsiliasi-reset")).ok()).toBe(true);
}

async function createComparison(page: Page, spend: string, impressions: number, clicks: number) {
  await page.goto("/iklan");
  await page.getByRole("button", { name: "Buat perbandingan" }).click();
  const dlg = page.getByRole("dialog", { name: "Buat perbandingan 7 hari" });
  await expect(dlg.getByLabel("Tanggal awal")).toHaveValue("2026-12-08");
  await expect(dlg.getByLabel("Tanggal akhir")).toHaveValue("2026-12-14");
  await dlg.getByLabel("Belanja Ads Manager").fill(spend);
  await dlg.getByLabel("Impresi Ads Manager").fill(String(impressions));
  await dlg.getByLabel("Klik tautan Ads Manager").fill(String(clicks));
  await dlg.getByRole("button", { name: "Bandingkan dengan angka aplikasi" }).click();
  return dlg;
}

async function shot(page: Page, name: string) {
  await fs.mkdir(DIR, { recursive: true });
  for (const u of SIZES) {
    await page.setViewportSize({ width: u.width, height: u.height });
    await page.goto("/iklan");
    await page.getByRole("region", { name: "Rekonsiliasi 7 hari dengan Ads Manager" }).waitFor();
    await fontsReady(page);
    await page.getByRole("region", { name: "Rekonsiliasi 7 hari dengan Ads Manager" }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(DIR, `${name}-${u.s}.png`), fullPage: true });
  }
  await page.setViewportSize({ width: 1440, height: 1200 });
}

test.describe("A1 rekonsiliasi Meta 7 hari (demo)", () => {
  test("awal: label laporan lengkap ditahan karena rekonsiliasi belum dibuat", async ({ page }) => {
    await resetAsOwner(page);
    await page.goto("/iklan");
    const status = page.getByRole("region", { name: "Status laporan Meta" });
    await expect(status.getByText("Ditahan", { exact: true })).toBeVisible();
    await expect(status.getByText(/Rekonsiliasi 7 hari dengan Ads Manager belum dibuat/)).toBeVisible();
    await expect(page.getByText("Belum ada rekonsiliasi.")).toBeVisible();
  });

  test("keuangan membuat angka cocok; pembuat tidak bisa menyatakan cocok sendiri; pemilik meninjau; label terbuka", async ({ page }) => {
    await loginAs(page, "Keuangan");
    const t = await appTotals(page);
    const dlg = await createComparison(page, t.spend, t.impressions, t.clicks);
    await expect(dlg.getByText(/Angka cocok\. Minta pengguna lain meninjau/)).toBeVisible();
    await dlg.getByRole("button", { name: "Selesai" }).click();
    const panel = page.getByRole("region", { name: "Rekonsiliasi 7 hari dengan Ads Manager" });
    await expect(panel.getByText("Menunggu tinjauan")).toBeVisible();
    await expect(page.getByRole("region", { name: "Status laporan Meta" }).getByText("Ditahan", { exact: true })).toBeVisible();

    await panel.getByRole("button", { name: "Tinjau" }).click();
    const rev = page.getByRole("dialog", { name: "Tinjau rekonsiliasi" });
    await expect(rev.getByLabel("Cocok")).toBeDisabled();
    await expect(rev.getByText(/Pembuat tidak boleh menyatakan cocok sendiri/)).toBeVisible();
    await page.keyboard.press("Escape");

    await loginAs(page, "Pemilik");
    await page.goto("/iklan");
    await page.getByRole("region", { name: "Rekonsiliasi 7 hari dengan Ads Manager" }).getByRole("button", { name: "Tinjau" }).click();
    const rev2 = page.getByRole("dialog", { name: "Tinjau rekonsiliasi" });
    await expect(rev2.getByLabel("Cocok")).toBeChecked();
    await rev2.getByLabel("Referensi bukti").fill("ekspor-ads-manager-8-14des.csv");
    await rev2.getByRole("button", { name: "Simpan tinjauan" }).click();
    await expect(page.getByRole("dialog", { name: "Tinjau rekonsiliasi" })).toBeHidden();
    const status = page.getByRole("region", { name: "Status laporan Meta" });
    await expect(status.getByText("Laporan lengkap", { exact: true }).first()).toBeVisible();
    await expect(status.getByText("Cocok", { exact: true })).toBeVisible();
    await shot(page, "rekonsiliasi-cocok");
  });

  test("selisih: tidak bisa dinyatakan cocok, label ditahan lagi dengan alasan terbaca (U25)", async ({ page }) => {
    await loginAs(page, "Keuangan");
    const t = await appTotals(page);
    const dlg = await createComparison(page, String(Number(t.spend) + 2500), t.impressions, t.clicks);
    await expect(dlg.getByText(/1 selisih ditemukan/)).toBeVisible();
    await dlg.getByRole("button", { name: "Selesai" }).click();
    await loginAs(page, "Pemilik");
    await page.goto("/iklan");
    const panel = page.getByRole("region", { name: "Rekonsiliasi 7 hari dengan Ads Manager" });
    await expect(panel.getByText("Lihat 1 dari 1 selisih")).toBeVisible();
    await panel.getByText("Lihat 1 dari 1 selisih").click();
    await expect(panel.getByRole("cell", { name: "Belanja", exact: true })).toBeVisible();
    await panel.getByRole("button", { name: "Tinjau" }).click();
    const rev = page.getByRole("dialog", { name: "Tinjau rekonsiliasi" });
    await expect(rev.getByLabel("Cocok")).toBeDisabled();
    await expect(rev.getByText(/Cocok tidak tersedia: Masih ada 1 selisih/)).toBeVisible();
    await rev.getByLabel("Referensi bukti").fill("TIKET-1204");
    await rev.getByLabel("Catatan (opsional)").fill("Selisih Rp2.500 belum dijelaskan");
    await rev.getByRole("button", { name: "Simpan tinjauan" }).click();
    await expect(page.getByRole("dialog", { name: "Tinjau rekonsiliasi" })).toBeHidden();
    const status = page.getByRole("region", { name: "Status laporan Meta" });
    await expect(status.getByText("Ditahan", { exact: true })).toBeVisible();
    await expect(status.getByText(/Rekonsiliasi terakhir masih selisih/)).toBeVisible();
    await shot(page, "rekonsiliasi-selisih");
  });

  test("marketing melihat status tetapi tidak punya tombol buat atau tinjau", async ({ page }) => {
    await loginAs(page, "Marketing");
    await page.goto("/iklan");
    await expect(page.getByRole("region", { name: "Status laporan Meta" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Buat perbandingan" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Tinjau" })).toHaveCount(0);
  });
});
