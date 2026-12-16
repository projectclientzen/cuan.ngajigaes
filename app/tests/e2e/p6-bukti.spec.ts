import fs from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { fontsReady, loginAs } from "./helpers";

// Bukti visual P6 (data sintetis, APP_MODE=demo) ke bukti/P6/ pada 1440x1120 dan 390x844. Tanpa pesan keluar.
test.describe.configure({ mode: "serial" });
test.setTimeout(180_000);

const DIR = path.resolve(__dirname, "../../../bukti/P6");
const SIZES = [
  { s: "1440", width: 1440, height: 1120 },
  { s: "390", width: 390, height: 844 },
];

async function shot(page: Page, name: string, prepare: (p: Page) => Promise<void>) {
  await fs.mkdir(DIR, { recursive: true });
  for (const u of SIZES) {
    await page.setViewportSize({ width: u.width, height: u.height });
    await prepare(page);
    await fontsReady(page);
    await page.screenshot({ path: path.join(DIR, `${name}-${u.s}.png`), fullPage: true });
  }
}

test("bukti P6: daftar, draf, audiens, persetujuan, hasil, STOP dan henti darurat", async ({ page }) => {
  await loginAs(page, "Pemilik");
  await page.request.post("/api/v1/demo/crm", { data: { action: "reset_clock" } });

  await shot(page, "broadcast-kosong", async (p) => {
    await p.goto("/broadcast");
    await expect(p.getByText("Belum ada draf.")).toBeVisible();
  });

  await page.setViewportSize({ width: 1440, height: 1120 });
  await page.goto("/broadcast");
  await page.getByRole("button", { name: "Buat draf" }).click();
  const dlg = page.getByRole("dialog", { name: "Buat draf broadcast" });
  await dlg.getByLabel("Nama broadcast").fill("Promo Paket Fiqih Lengkap");
  await dlg.getByLabel("Pembeli produk").selectOption({ index: 2 });
  await dlg.getByLabel("Produk yang ditawarkan").selectOption({ index: 5 });
  await dlg.getByLabel(/Tautan penawaran/).fill("https://toko.contoh.test/paket-fiqih");
  await fontsReady(page);
  await page.screenshot({ path: path.join((await fs.mkdir(DIR, { recursive: true }), DIR), "buat-draf-1440.png") });
  await dlg.getByRole("button", { name: "Simpan draf" }).click();
  await expect(page).toHaveURL(/\/broadcast\/[0-9a-f-]{36}/);
  const detailUrl = page.url();
  await page.getByRole("button", { name: "Periksa audiens" }).click();
  await expect(page.getByRole("table", { name: "Rincian audiens" })).toBeVisible();
  await expect(page.getByText(/Jumlah cocok/)).toBeVisible();

  await shot(page, "draf-audiens", async (p) => {
    await p.goto(detailUrl);
    await expect(p.getByRole("heading", { name: "Promo Paket Fiqih Lengkap", level: 1 })).toBeVisible();
    await p.getByRole("button", { name: "Periksa ulang" }).click();
    await expect(p.getByText(/Jumlah cocok/)).toBeVisible();
  });

  await page.setViewportSize({ width: 1440, height: 1120 });
  await page.goto(detailUrl);
  await page.getByRole("button", { name: "Setujui versi 1" }).click();
  await expect(page.getByText(/penerima dibekukan/)).toBeVisible();
  await page.getByRole("button", { name: /Jadwalkan \(Simulasi\)/ }).click();
  await shot(page, "konfirmasi-jadwal", async (p) => {
    await expect(p.getByRole("dialog", { name: /Konfirmasi jadwal/ })).toBeVisible();
  });
  await page.getByRole("dialog").getByRole("button", { name: "Jadwalkan", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Hasil" })).toBeVisible();

  await shot(page, "hasil-terjadwal", async (p) => {
    await p.goto(detailUrl);
    await expect(p.getByRole("heading", { name: "Hasil" })).toBeVisible();
  });

  await page.goto(detailUrl);
  await page.getByRole("button", { name: "Majukan 1 jam" }).click();
  await page.getByRole("button", { name: "Majukan 1 jam" }).click();
  await expect(page.getByText("Diterima penyedia", { exact: true }).first()).toBeVisible();
  await page.getByRole("button", { name: "Simulasi: sampai" }).first().click();
  await page.getByRole("button", { name: "Simulasi: STOP" }).nth(2).click();
  await shot(page, "hasil-terkirim", async (p) => {
    await p.goto(detailUrl);
    await expect(p.getByRole("heading", { name: "Hasil" })).toBeVisible();
  });

  await page.goto("/broadcast");
  await page.getByRole("button", { name: "Henti darurat" }).click();
  const dlg2 = page.getByRole("dialog", { name: "Henti darurat pengiriman" });
  await dlg2.getByLabel("Alasan").fill("Uji henti darurat");
  await dlg2.getByRole("button", { name: "Hentikan semua pengiriman" }).click();
  await expect(page.getByText(/Pengiriman dihentikan: Uji henti darurat/)).toBeVisible();
  await shot(page, "broadcast-henti-darurat", async (p) => {
    await p.goto("/broadcast");
    await expect(p.getByText(/Pengiriman dihentikan/)).toBeVisible();
  });
  await page.request.post("/api/v1/woowa/recover", { data: { reason: "Sudah aman", confirm_payments: true, confirm_optouts: true, confirm_sent: true } });
  await shot(page, "broadcast-daftar", async (p) => {
    await p.goto("/broadcast");
    await expect(p.getByText("Promo Paket Fiqih Lengkap")).toBeVisible();
  });
});
