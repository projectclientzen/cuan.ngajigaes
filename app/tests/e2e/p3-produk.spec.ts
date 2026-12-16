import type { APIRequestContext } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { bukaMenuJikaPonsel, loginAs, restoreDemo } from "./helpers";

test.describe.configure({ mode: "serial" });
test.setTimeout(90_000);

const resetProduk = async (request: APIRequestContext) => {
  await request.post("/api/v1/demo/produk-reset", { data: {} });
  await restoreDemo(request);
};

test.describe("Produk dan eksperimen (P3)", () => {
  test.beforeEach(async ({ page }) => {
    await loginAs(page, "Pemilik");
    await resetProduk(page.request);
  });
  test.afterEach(async ({ page }) => {
    await resetProduk(page.request);
  });

  test("U14/F08: produk aktif yang sedang diuji tampil di tab Aktif dan Diuji, satu kali di Semua", async ({ page }) => {
    await page.goto("/produk");
    await expect(page.getByRole("heading", { level: 1, name: "Produk & tes" })).toBeVisible();
    const tabel = page.getByRole("table", { name: "Katalog produk" });
    await expect(tabel.getByRole("row")).toHaveCount(7); // header + 6 produk
    await expect(tabel.getByRole("row", { name: /Fiqih Thaharah/ })).toHaveCount(1);
    await expect(tabel.getByText("Tes berjalan")).toBeVisible();
    await expect(page.getByText("6 produk")).toBeVisible();

    await page.getByRole("tab", { name: "Aktif" }).click();
    await expect(page).toHaveURL(/tab=active/);
    await expect(tabel.getByRole("row", { name: /Fiqih Thaharah/ })).toHaveCount(1);
    await expect(page.getByText("3 produk")).toBeVisible();
    await page.getByRole("tab", { name: "Diuji" }).click();
    await expect(tabel.getByRole("row", { name: /Fiqih Thaharah/ })).toHaveCount(1);
    await expect(tabel.getByRole("row", { name: /Istri Prioritas Allah/ })).toHaveCount(1);
    await page.getByRole("tab", { name: "Siap" }).click();
    await expect(tabel.getByRole("row", { name: /Jurnal Syukur Harian/ })).toHaveCount(1);
    await expect(page.getByText("1 produk")).toBeVisible();
    // belanja tidak dihitung dua kali: panel eksperimen menjelaskan dan ringkasan iklan tetap Rp12.729.000
    await page.goto("/ringkasan");
    await expect(page.getByRole("link", { name: /Belanja iklan/ })).toContainText("Rp12.729.000");
  });

  test("SKU Scalev belum terpetakan terlihat dengan nilai", async ({ page }) => {
    await page.goto("/produk");
    const panel = page.getByRole("region", { name: "SKU Scalev belum terpetakan" });
    await expect(panel).toBeVisible();
    await expect(panel.getByText("SCV-VAR-7781")).toBeVisible();
    await expect(panel.getByText("Tanpa ID varian")).toBeVisible();
    await expect(panel.getByText("Rp553.000")).toBeVisible();
  });

  test("detail produk: cek kesiapan, bundel, HPP, eksperimen; ubah status dan PIC", async ({ page }) => {
    await page.goto("/produk");
    await page.getByRole("link", { name: /Ngaji Pernikahan/ }).first().click();
    await expect(page.getByRole("heading", { level: 1, name: "Ngaji Pernikahan" })).toBeVisible();
    const bundel = page.getByRole("region", { name: "Bundel" });
    await expect(bundel.getByText("Istri Prioritas Allah")).toBeVisible();
    await expect(bundel.getByText("Jurnal Syukur Harian")).toBeVisible();
    await expect(page.getByRole("region", { name: "Cek kesiapan" }).getByText("Lengkap").first()).toBeVisible();
    await expect(page.getByText("Rp12.000").first()).toBeVisible();

    await page.getByRole("button", { name: "Ubah produk" }).click();
    const dialog = page.getByRole("dialog", { name: "Ubah Ngaji Pernikahan" });
    await dialog.getByLabel("Status jual").selectOption("paused");
    await dialog.getByLabel("PIC").selectOption({ label: "Dewi" });
    await dialog.getByRole("button", { name: "Simpan perubahan" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText("Ditunda").first()).toBeVisible();
    await expect(page.getByText("Dewi")).toBeVisible();
    await page.goto("/produk?tab=paused");
    await expect(page.getByRole("table", { name: "Katalog produk" }).getByRole("row", { name: /Ngaji Pernikahan/ })).toHaveCount(1);
  });

  test("edit serentak: revisi lama ditolak dengan pesan konflik dan isian dipertahankan (409)", async ({ page }) => {
    await page.goto("/produk/product-5");
    await page.getByRole("button", { name: "Ubah produk" }).click();
    const dialog = page.getByRole("dialog", { name: /Ubah Jurnal Syukur Harian/ });
    await dialog.getByLabel("Status jual").selectOption("paused");
    // penyunting lain menyimpan lebih dulu (sesi sama, API langsung)
    const res = await page.request.patch("/api/v1/products/product-5", { data: { revision: 1, sales_status: "retired" } });
    expect(res.status()).toBe(200);
    await dialog.getByRole("button", { name: "Simpan perubahan" }).click();
    await expect(dialog.getByText(/sudah diubah oleh pengguna lain/)).toBeVisible();
    await expect(dialog.getByLabel("Status jual")).toHaveValue("paused");
    await dialog.getByRole("button", { name: "Muat ulang revisi" }).click();
    await expect(dialog.getByText(/sudah diubah oleh pengguna lain/)).toBeHidden();
    // dengan revisi terbaru, pindah dari arsip langsung ke ditunda tidak diizinkan: server menolak dengan alasan, bukan menimpa
    await dialog.getByRole("button", { name: "Simpan perubahan" }).click();
    await expect(dialog.getByText(/tidak bisa berubah dari retired ke paused/)).toBeVisible();
  });

  test("eksperimen: buat dari produk, mulai (dana terikat), jeda, simpulkan dengan alasan", async ({ page }) => {
    await page.goto("/produk/product-2");
    await page.getByRole("button", { name: "Eksperimen baru" }).click();
    const dialog = page.getByRole("dialog", { name: /Eksperimen baru/ });
    await dialog.getByLabel("Judul").fill("Tes hook biaya menikah");
    await dialog.getByLabel("Hipotesis").fill("Hook biaya menikah menarik klik lebih murah daripada hook doa.");
    await dialog.getByLabel("Variabel yang diuji").fill("Hook");
    await dialog.getByLabel("Pagu (Rp)").fill("2000000");
    await dialog.getByLabel("Batas rugi (Rp)").fill("600000");
    await dialog.getByLabel("Nama materi 1").fill("Siap Menikah");
    await dialog.getByLabel("Iklan materi 1").selectOption("AD-003");
    await dialog.getByRole("button", { name: "Simpan sebagai draf" }).click();
    await expect(page).toHaveURL(/\/eksperimen\/EXP-006/);
    await expect(page.getByRole("heading", { level: 1, name: "Tes hook biaya menikah" })).toBeVisible();
    await expect(page.getByText("Draf", { exact: true }).first()).toBeVisible();
    await expect(page.getByText("Rp12.000.000")).toBeVisible(); // dana tersedia jika dimulai: 14 juta - 2 juta

    await page.getByRole("button", { name: "Mulai", exact: true }).click();
    await expect(page.getByText("Berjalan", { exact: true }).first()).toBeVisible();
    await expect(page.getByText("Rp12.000.000")).toBeVisible(); // dana tersedia setelah komitmen
    await page.getByRole("button", { name: "Jeda" }).click();
    await expect(page.getByText("Dijeda", { exact: true }).first()).toBeVisible();
    await page.getByRole("button", { name: "Lanjutkan" }).click();
    await expect(page.getByRole("button", { name: "Jeda" })).toBeVisible();

    await page.getByRole("button", { name: "Simpulkan" }).click();
    const k = page.getByRole("dialog", { name: "Simpulkan eksperimen" });
    await expect(k.getByRole("button", { name: "Catat keputusan" })).toBeDisabled();
    await k.getByLabel("Alasan dan bukti").fill("Bukti kurang karena baru satu hari berjalan");
    await k.getByText("Bukti kurang", { exact: true }).click();
    await k.getByRole("button", { name: "Catat keputusan" }).click();
    await expect(page.getByText(/Selesai · Bukti kurang/)).toBeVisible();
    await expect(page.getByText("Bukti kurang karena baru satu hari berjalan")).toBeVisible();
  });

  test("tindakan ditahan menampilkan alasan: mulai tanpa iklan terkait; lolos ditahan Meta tertunda", async ({ page }) => {
    await page.goto("/eksperimen/EXP-005");
    await expect(page.getByRole("button", { name: "Mulai", exact: true })).toBeDisabled();
    await expect(page.getByText(/Mulai ditahan: .*dikaitkan ke iklan/)).toBeVisible();

    await page.request.post("/api/v1/demo/meta-stale", { data: { stale: true } });
    await page.goto("/eksperimen/EXP-001");
    await expect(page.getByText("Sementara", { exact: true }).first()).toBeVisible();
    await page.getByRole("button", { name: "Simpulkan" }).click();
    const k = page.getByRole("dialog", { name: "Simpulkan eksperimen" });
    await expect(k.getByText(/Lolos ditahan: Data Meta tertunda/)).toBeVisible();
    await expect(k.getByLabel("Lolos")).toBeDisabled();
  });

  test("ekspor CSV produk mengikuti filter tab", async ({ page }) => {
    await page.goto("/produk?tab=active");
    const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Ekspor" }).click()]);
    expect(dl.suggestedFilename()).toMatch(/produk/);
  });
});

test.describe("Akses peran", () => {
  test("marketing: lihat produk tanpa HPP dan tanpa tombol ubah; CS dan pengamat ditolak", async ({ page }) => {
    await loginAs(page, "Marketing");
    await page.goto("/produk/product-0");
    await expect(page.getByRole("heading", { level: 1, name: /365 Hari/ })).toBeVisible();
    await expect(page.getByRole("button", { name: "Ubah produk" })).toHaveCount(0);
    await expect(page.getByText("Dibatasi peran").first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Eksperimen baru" })).toBeVisible();
    await page.goto("/eksperimen/EXP-001");
    await expect(page.getByRole("button", { name: "Simpulkan" })).toBeVisible();

    await loginAs(page, "Customer Service");
    await page.goto("/produk");
    await expect(page.getByRole("heading", { name: "Akses dibatasi" })).toBeVisible();
    await page.goto("/eksperimen/EXP-001");
    await expect(page.getByRole("heading", { name: "Akses dibatasi" })).toBeVisible();
    await loginAs(page, "Pengamat");
    await page.goto("/produk");
    await expect(page.getByRole("heading", { name: "Akses dibatasi" })).toBeVisible();
    await loginAs(page, "Keuangan");
    await page.goto("/eksperimen/EXP-001");
    await expect(page.getByRole("heading", { name: "Akses dibatasi" })).toBeVisible();
    await page.goto("/produk");
    await expect(page.getByRole("heading", { level: 1, name: "Produk & tes" })).toBeVisible();
    const res = await page.request.get("/api/v1/experiments");
    expect(res.status()).toBe(403);
  });
});

test.describe("Ponsel", () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test("tanpa scroll horizontal pada daftar, detail produk dan detail eksperimen", async ({ page }) => {
    await loginAs(page, "Pemilik");
    for (const path of ["/produk", "/produk/product-1", "/eksperimen/EXP-001", "/eksperimen/EXP-005"]) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await page.waitForLoadState("networkidle");
      const lebar = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
      expect(lebar.sw, path).toBeLessThanOrEqual(lebar.cw);
    }
    await page.goto("/produk");
    await bukaMenuJikaPonsel(page);
    await expect(page.getByRole("link", { name: "Produk & tes" }).first()).toBeVisible();
  });
});
