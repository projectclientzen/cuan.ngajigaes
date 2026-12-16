import { expect, test } from "@playwright/test";
import type { APIRequestContext } from "@playwright/test";
import { loginAs, restoreDemo } from "./helpers";

/** Selain target Rp80 juta, pulihkan pagu Rp24 juta, dasar omzet dan bobot merata (state demo hidup di memori server). */
async function restoreP3(request: APIRequestContext): Promise<void> {
  await restoreDemo(request);
  const res = await request.get("/api/v1/targets");
  if (!res.ok()) return;
  const { target } = (await res.json()) as { target: { revision: number; spend_limit: string | null; basis: string; day_weights: number[] | null } };
  if (target.spend_limit !== "24000000" || target.basis !== "paid_revenue" || target.day_weights !== null) {
    await request.put("/api/v1/targets/2026-12", { data: { goal: 80_000_000, revision: target.revision, reason: "pulihkan data uji", spend_limit: 24_000_000, basis: "paid_revenue", day_weights: null } });
  }
}

test.describe.configure({ mode: "serial" });

const Q = "?from=2026-12-01&to=2026-12-15";

test.describe("Keuangan (P3)", () => {
  test.beforeEach(async ({ page }) => {
    await loginAs(page, "Pemilik");
    await restoreP3(page.request);
  });
  test.afterEach(async ({ page }) => {
    await restoreP3(page.request);
  });

  test("laba rugi memakai angka kontrol, anggaran dan status pembayaran", async ({ page }) => {
    await page.goto("/keuangan");
    await expect(page.getByRole("heading", { level: 1, name: "Keuangan" })).toBeVisible();
    await expect(page.getByText("Laporan manajemen · 1 Des 2026 – 15 Des 2026")).toBeVisible();
    const laba = page.getByRole("region", { name: "Laba rugi" });
    const rows: [string, string][] = [
      ["Omzet lunas", "Rp52.007.000"],
      ["HPP produk", "- Rp6.276.000"],
      ["Laba kotor", "Rp45.731.000"],
      ["Biaya transaksi", "- Rp1.300.175"],
      ["Belanja Meta", "- Rp12.729.000"],
      ["Kontribusi setelah iklan", "Rp31.701.825"],
      ["Beban operasional", "- Rp3.525.000"],
      ["Laba operasional", "Rp28.176.825"],
    ];
    for (const [label, value] of rows) await expect(laba.getByText(label, { exact: true }).locator("xpath=ancestor::*[self::a or self::div][1]")).toContainText(value);
    await expect(laba.getByText(/Simulasi produk digital tanpa refund/)).toBeVisible();
    await expect(laba.getByText("Refund", { exact: true })).toHaveCount(0); // tanpa refund, baris refund tidak dipajang
    await expect(laba.getByText("Laba sementara")).toHaveCount(0);

    const anggaran = page.getByRole("region", { name: "Anggaran Desember" });
    await expect(anggaran).toContainText("Rp24.000.000");
    await expect(anggaran).toContainText("Rp12.729.000");
    await expect(anggaran).toContainText("Rp11.271.000");
    await expect(anggaran.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "53");
    const bayar = page.getByRole("region", { name: "Status pembayaran" });
    await expect(bayar).toContainText("523");
    await expect(bayar).toContainText("22");
    await expect(bayar.getByText("Pencairan bank belum tersedia di data simulasi.")).toBeVisible();

    // KPI dan tautan bukti
    await expect(page.getByRole("link", { name: /Omzet lunas/ }).first()).toContainText("Rp52.007.000");
    await expect(page.getByRole("link", { name: /Laba operasional/ }).first()).toContainText("Rp28.176.825");
    await laba.getByRole("link", { name: /Omzet lunas/ }).click();
    await expect(page).toHaveURL(/\/data\?status=paid/);
  });

  test("Meta tertunda: laba sementara dengan penyebab, nilai belanja lama tetap, saran ditahan", async ({ page }) => {
    await page.request.post("/api/v1/demo/meta-stale", { data: { stale: true } });
    await page.goto("/keuangan");
    await expect(page.getByText(/Biaya Meta terakhir 21.30 WIB/)).toBeVisible();
    const laba = page.getByRole("region", { name: "Laba rugi" });
    await expect(laba.getByText("Laba sementara").first()).toBeVisible();
    await expect(laba.getByText(/Sinkron belanja iklan tertunda/).first()).toBeVisible();
    await expect(laba.getByText("- Rp12.729.000")).toBeVisible();
    await expect(laba.getByText("Rp52.007.000")).toBeVisible();
  });

  test("catat biaya manual: validasi, masuk laba rugi, referensi ganda ditolak, batalkan", async ({ page }) => {
    await page.goto("/keuangan?tab=biaya");
    await expect(page.getByRole("heading", { name: "Biaya periode ini" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "HPP per SKU" })).toBeVisible();
    await page.getByRole("button", { name: "Catat biaya" }).click();
    const dialog = page.getByRole("dialog", { name: "Catat biaya" });
    await dialog.getByRole("button", { name: "Simpan biaya" }).click();
    await expect(dialog.getByText("Masukkan bilangan bulat rupiah, minimal 0.")).toBeVisible();
    await expect(dialog.getByText("Isi nomor referensi atau keterangan bukti.")).toBeVisible();
    await dialog.getByLabel("Jenis biaya").selectOption("vps");
    await dialog.getByLabel("Jumlah (Rp)").fill("150000");
    await dialog.getByLabel("Referensi atau bukti").fill("E2E-VPS-1");
    await dialog.getByRole("button", { name: "Simpan biaya" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText("VPS dan server").first()).toBeVisible();

    await page.goto("/keuangan");
    await expect(page.getByRole("region", { name: "Laba rugi" })).toContainText("- Rp3.675.000");
    await expect(page.getByRole("region", { name: "Laba rugi" })).toContainText("Rp28.026.825");

    // referensi yang sama dengan isi berbeda → pesan konflik, input dipertahankan
    await page.goto("/keuangan?tab=biaya");
    await page.getByRole("button", { name: "Catat biaya" }).click();
    const d2 = page.getByRole("dialog", { name: "Catat biaya" });
    await d2.getByLabel("Jumlah (Rp)").fill("999");
    await d2.getByLabel("Referensi atau bukti").fill("E2E-VPS-1");
    await d2.getByRole("button", { name: "Simpan biaya" }).click();
    await expect(d2.getByText(/Satu biaya hanya dicatat sekali/)).toBeVisible();
    await expect(d2.getByLabel("Jumlah (Rp)")).toHaveValue("999");
    await d2.getByRole("button", { name: "Tutup" }).click();

    // batalkan dengan alasan: kembali ke angka kontrol
    await page.getByRole("row", { name: /VPS dan server/ }).getByRole("button").first().click();
    const det = page.getByRole("dialog", { name: "Detail biaya" });
    await det.getByRole("button", { name: "Batalkan biaya" }).click();
    await expect(det.getByText("Alasan minimal 3 karakter.")).toBeVisible();
    await det.getByLabel("Alasan pembatalan").fill("Salah input uji");
    await det.getByRole("button", { name: "Batalkan biaya" }).click();
    await expect(det).toBeHidden();
    await page.goto("/keuangan");
    await expect(page.getByRole("region", { name: "Laba rugi" })).toContainText("Rp28.176.825");
  });

  test("HPP simulasi read-only; pencairan dan rekonsiliasi menyatakan data belum tersedia", async ({ page }) => {
    await page.goto("/keuangan?tab=biaya");
    await expect(page.getByText("HPP pada data simulasi seragam dan tidak dapat diubah di sini.")).toBeVisible();
    await expect(page.getByRole("table", { name: "HPP per SKU" })).toContainText("Rp12.000");
    await page.goto("/keuangan?tab=pencairan");
    await expect(page.getByText("Pencairan bank belum tersedia di data simulasi.")).toBeVisible();
    await expect(page.getByText(/Dana tidak ditebak dari omzet/)).toBeVisible();
    await page.goto("/keuangan?tab=rekonsiliasi");
    await expect(page.getByText("Pencairan bank belum tersedia di data simulasi.")).toBeVisible();
  });

  test("ekspor keuangan mengunduh CSV sesuai periode", async ({ page }) => {
    await page.goto(`/keuangan${Q}`);
    const dl = page.waitForEvent("download");
    await page.getByRole("button", { name: "Ekspor" }).click();
    const file = await dl;
    expect(file.suggestedFilename()).toBe("NgajiGaes-simulasi-finance-2026-12-01_2026-12-15.csv");
  });

  test("peran: keuangan boleh, CS, marketing dan pengamat melihat Akses dibatasi tanpa angka", async ({ page }) => {
    await loginAs(page, "Keuangan");
    await page.goto("/keuangan");
    await expect(page.getByText("Rp28.176.825").first()).toBeVisible();
    for (const role of ["Customer Service", "Marketing", "Pengamat"] as const) {
      await loginAs(page, role);
      await page.goto("/keuangan");
      await expect(page.getByRole("heading", { name: "Akses dibatasi" })).toBeVisible();
      await expect(page.getByText("Rp52.007.000")).toHaveCount(0);
      expect((await page.request.get("/api/v1/finance")).status()).toBe(403);
    }
  });

  test("ponsel 390 px: tanpa scroll horizontal, laba rugi dan tab terbaca", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    for (const tab of ["", "?tab=biaya", "?tab=pencairan", "?tab=rekonsiliasi"]) {
      await page.goto(`/keuangan${tab}`);
      await expect(page.getByRole("heading", { level: 1, name: "Keuangan" })).toBeVisible();
      await expect(page.getByRole("tablist", { name: "Bagian keuangan" })).toBeVisible();
      await page.waitForLoadState("networkidle");
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, tab).toBeLessThanOrEqual(0);
    }
  });
});

test.describe("Target: pagu, dasar dan bobot (P3)", () => {
  test.beforeEach(async ({ page }) => {
    await loginAs(page, "Pemilik");
    await restoreP3(page.request);
  });
  test.afterEach(async ({ page }) => {
    await restoreP3(page.request);
  });

  test("ubah target menyimpan pagu dan dasar; bobot harus 100%; riwayat bertambah; keuangan memakai pagu baru", async ({ page }) => {
    await page.goto("/target");
    await page.getByRole("button", { name: "Ubah target" }).click();
    const dialog = page.getByRole("dialog", { name: "Target Desember 2026" });
    await dialog.getByLabel("Pagu iklan bulanan (Rp, opsional)").fill("30000000");
    await dialog.getByLabel("Alasan perubahan (opsional)").fill("Kampanye Natal");
    // bobot: ubah satu hari sehingga total bukan 100% → ditolak di klien dengan pesan jelas
    await dialog.getByRole("button", { name: "Atur bobot per hari" }).click();
    await dialog.getByLabel("Bobot hari ke-1 (%)").fill("5");
    await expect(dialog.getByText(/harus tepat 100%/)).toBeVisible();
    await dialog.getByRole("button", { name: "Simpan target" }).click();
    await expect(dialog.getByText(/Bobot harian harus berjumlah tepat 100%/)).toBeVisible();
    await dialog.getByRole("button", { name: "Kembali ke merata" }).click();
    await dialog.getByRole("button", { name: "Simpan target" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("region", { name: "Pagu" })).toContainText("Rp30.000.000");
    await expect(page.getByText("Kampanye Natal")).toBeVisible();
    await page.goto("/keuangan");
    await expect(page.getByRole("region", { name: "Anggaran Desember" })).toContainText("Rp30.000.000");
    await expect(page.getByRole("region", { name: "Anggaran Desember" })).toContainText("Rp17.271.000");
  });

  test("edit serentak: revisi lama ditolak dan pesan konflik memuat ulang tanpa menghapus isian", async ({ page, browser }) => {
    await page.goto("/target");
    await page.getByRole("button", { name: "Ubah target" }).click();
    const dialog = page.getByRole("dialog", { name: "Target Desember 2026" });
    await dialog.getByLabel("Target omzet lunas (Rp)").fill("65000000");
    // penyunting lain menyimpan lebih dulu
    const ctx2 = await browser.newContext({ baseURL: "http://localhost:3100" });
    const p2 = await ctx2.newPage();
    await loginAs(p2, "Pemilik");
    const cur = (await (await p2.request.get("/api/v1/targets")).json()) as { target: { revision: number } };
    expect((await p2.request.put("/api/v1/targets/2026-12", { data: { goal: 70_000_000, revision: cur.target.revision, reason: "Penyunting lain" } })).status()).toBe(200);
    await ctx2.close();
    await dialog.getByRole("button", { name: "Simpan target" }).click();
    await expect(dialog.getByText(/Target sudah diubah oleh pengguna lain/)).toBeVisible();
    await expect(dialog.getByLabel("Target omzet lunas (Rp)")).toHaveValue("65000000");
  });
});
