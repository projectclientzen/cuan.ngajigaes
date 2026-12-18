import fs from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { fontsReady, loginAs, restoreDemo } from "./helpers";

// P7: saran iklan (PRD 17) di layar yang sudah ada. Data simulasi, APP_MODE=demo. Hanya catatan internal.
test.describe.configure({ mode: "serial" });
test.setTimeout(120_000);

const DIR = path.resolve(__dirname, "../../../bukti/P7");
const SIZES = [
  { s: "1440", width: 1440, height: 1120 },
  { s: "390", width: 390, height: 844 },
];

async function setPagu(page: Page, spendLimit: number): Promise<void> {
  const t = (await (await page.request.get("/api/v1/targets")).json()) as { target: { revision: number; goal: string } };
  const r = await page.request.put("/api/v1/targets/2026-12", { data: { goal: t.target.goal, spend_limit: spendLimit, revision: t.target.revision, reason: "uji pagu U11" } });
  expect(r.ok()).toBe(true);
}

async function shot(page: Page, name: string, go: string, ready: () => Promise<void>) {
  await fs.mkdir(DIR, { recursive: true });
  for (const u of SIZES) {
    await page.setViewportSize({ width: u.width, height: u.height });
    await page.goto(go);
    await ready();
    await fontsReady(page);
    await page.screenshot({ path: path.join(DIR, `${name}-${u.s}.png`), fullPage: true });
  }
}

test.describe("P7 saran iklan", () => {
  test.beforeEach(async ({ page }) => {
    await loginAs(page, "Pemilik");
    await restoreDemo(page.request);
    await setPagu(page, 24_000_000);
  });
  test.afterEach(async ({ page }) => {
    await restoreDemo(page.request);
    await setPagu(page, 24_000_000);
  });

  test("tabel iklan menampilkan saran menurut prioritas aturan", async ({ page }) => {
    await page.goto("/iklan");
    const tabel = page.getByRole("region", { name: "Performa per iklan" }).getByRole("table");
    await expect(tabel.getByRole("row", { name: /Tanya Jawab Keluarga/ })).toContainText("Batas rugi");
    await expect(tabel.getByRole("row", { name: /Cerita Seorang Istri/ })).toContainText("Fatigue");
    await expect(tabel.getByText("Naikkan").first()).toBeVisible();
  });

  test("detail: alasan, versi aturan, pembanding, PIC, waktu tinjau dan penegasan tanpa perubahan platform", async ({ page }) => {
    await page.goto("/iklan/AD-004");
    const panel = page.getByRole("region", { name: "Saran mesin" });
    await expect(panel).toBeVisible();
    await expect(panel).toContainText("Indikasi fatigue");
    await expect(panel).toContainText("Frekuensi naik 54,2%");
    await expect(panel).toContainText("hipotesis");
    await expect(panel).toContainText("saran-v1-simulasi");
    await expect(panel).toContainText("1 Des 2026 s.d. 15 Des 2026 dibanding 16 Nov 2026 s.d. 30 Nov 2026");
    await expect(panel.getByRole("group", { name: "Periode ini" })).toContainText("3,7");
    await expect(panel.getByRole("group", { name: "Periode sebelumnya" })).toContainText("2,4");
    await expect(panel).toContainText("Tinjau berikutnya");
    await expect(panel).toContainText("PIC");
    await expect(panel).toContainText("Target CPA");
    await expect(panel).toContainText("Sisa pagu iklan bulan ini");
    await expect(panel).toContainText("Aplikasi tidak mengubah budget atau iklan di Meta");
    // tidak ada tombol untuk mengubah budget di Meta
    await expect(page.getByRole("button", { name: /naikkan budget|ubah budget|terapkan/i })).toHaveCount(0);
  });

  test("U11: CPA layak naik tetapi pagu habis. Peringatan pagu menang dan tidak ada usulan kenaikan", async ({ page }) => {
    await page.goto("/iklan/AD-001");
    const panel = page.getByRole("region", { name: "Saran mesin" });
    await expect(panel).toContainText("Naikkan budget");
    await expect(panel).toContainText("Usulan: naikkan 10%");
    await setPagu(page, 12_000_000);
    await page.reload();
    await expect(panel).toContainText("Pagu iklan habis");
    await expect(panel).toContainText("sudah mencapai pagu Rp12.000.000");
    await expect(panel).not.toContainText("Usulan: naikkan");
    await page.goto("/iklan");
    const tabel = page.getByRole("region", { name: "Performa per iklan" }).getByRole("table");
    await expect(tabel.getByRole("row", { name: /Cerita Seorang Istri/ })).toContainText("Pagu habis");
    // tidak ada permintaan keluar ke platform iklan selama halaman dimuat
    const keluar: string[] = [];
    page.on("request", (r) => {
      const u = new URL(r.url());
      if (!/^(localhost|127\.0\.0\.1)$/.test(u.hostname)) keluar.push(u.hostname);
    });
    await page.goto("/iklan/AD-001");
    await expect(page.getByRole("region", { name: "Saran mesin" })).toBeVisible();
    expect(keluar).toEqual([]);
  });

  test("catat keputusan atas saran: PIC, sudah dilaksanakan, lalu jeda 72 jam menahan kenaikan berikutnya", async ({ page }) => {
    await page.goto("/iklan/AD-002");
    await expect(page.getByRole("region", { name: "Saran mesin" })).toContainText("Naikkan budget");
    await page.getByRole("button", { name: "Catat keputusan" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Saran saat ini: Naikkan budget");
    await expect(dialog.getByLabel("Perubahan ini sudah saya lakukan manual di Ads Manager")).toHaveCount(0);
    await dialog.getByText("Setuju").click();
    await dialog.getByLabel("Perubahan ini sudah saya lakukan manual di Ads Manager").check();
    await dialog.getByRole("textbox").fill("Naik 10% di level kampanye, dilakukan manual (uji otomatis)");
    await dialog.getByRole("button", { name: "Simpan keputusan" }).click();
    await expect(page.getByText(/Keputusan tersimpan · Setuju · sudah dilaksanakan manual/)).toBeVisible();
    await page.reload();
    const panel = page.getByRole("region", { name: "Saran mesin" });
    await expect(panel).toContainText("Pertahankan");
    await expect(panel).toContainText("72 jam");
  });

  test("Meta tertunda: saran ditahan dan alasan tampil; Setuju tidak tersedia", async ({ page }) => {
    await page.request.post("/api/v1/demo/meta-stale", { data: { stale: true } });
    await page.goto("/iklan/AD-001");
    const panel = page.getByRole("region", { name: "Saran mesin" });
    await expect(panel).toContainText("Data belum bisa dipakai");
    await expect(panel).toContainText("Sinkron Meta lebih dari 60 menit");
    await expect(page.getByRole("button", { name: "Catat keputusan" })).toBeDisabled();
  });

  test("ringkasan menunjuk saran paling mendesak", async ({ page }) => {
    await page.goto("/ringkasan");
    const link = page.getByRole("link", { name: /Periksa performa iklan/ });
    await expect(link).toContainText("2 iklan perlu ditinjau");
    await expect(link).toHaveAttribute("href", "/iklan/AD-006");
  });

  test("ponsel 390: panel saran tanpa scroll horizontal", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/iklan/AD-004");
    await expect(page.getByRole("region", { name: "Saran mesin" })).toBeVisible();
    const lebar = await page.evaluate(() => ({ s: document.documentElement.scrollWidth, c: document.documentElement.clientWidth }));
    expect(lebar.s).toBeLessThanOrEqual(lebar.c);
  });

  test("marketing boleh melihat saran dan mencatat keputusan; CS tidak punya akses iklan", async ({ page }) => {
    await loginAs(page, "Marketing");
    await page.goto("/iklan/AD-004");
    await expect(page.getByRole("region", { name: "Saran mesin" })).toBeVisible();
    expect((await page.request.get("/api/v1/ads/suggestions")).status()).toBe(200);
    await loginAs(page, "Customer Service");
    expect((await page.request.get("/api/v1/ads/suggestions")).status()).toBe(403);
    await loginAs(page, "Pemilik"); // afterEach memulihkan data lewat sesi pemilik
  });
});

test.describe("Bukti P7", () => {
  test.skip(!process.env.BUKTI_P7, "Set BUKTI_P7=1 untuk menulis ke bukti/P7");
  test("tangkapan layar saran (1440 dan 390)", async ({ page }) => {
    await loginAs(page, "Pemilik");
    await restoreDemo(page.request);
    await setPagu(page, 24_000_000);
    const tabelSiap = () => expect(page.getByRole("region", { name: "Performa per iklan" }).getByRole("table")).toBeVisible();
    await shot(page, "iklan-saran", "/iklan", tabelSiap);
    await shot(page, "saran-fatigue", "/iklan/AD-004", () => expect(page.getByRole("region", { name: "Saran mesin" })).toContainText("Frekuensi naik"));
    await shot(page, "saran-batas-rugi", "/iklan/AD-006", () => expect(page.getByRole("region", { name: "Saran mesin" })).toContainText("Batas rugi"));
    await shot(page, "saran-naikkan", "/iklan/AD-001", () => expect(page.getByRole("region", { name: "Saran mesin" })).toContainText("Usulan: naikkan"));
    await shot(page, "ringkasan-saran", "/ringkasan", () => expect(page.getByRole("link", { name: /Periksa performa iklan/ })).toBeVisible());
    await setPagu(page, 12_000_000);
    await shot(page, "saran-u11-pagu-habis", "/iklan/AD-001", () => expect(page.getByRole("region", { name: "Saran mesin" })).toContainText("Pagu iklan habis"));
    await setPagu(page, 24_000_000);
    await page.request.post("/api/v1/demo/meta-stale", { data: { stale: true } });
    await shot(page, "saran-meta-tertunda", "/iklan/AD-001", () => expect(page.getByRole("region", { name: "Saran mesin" })).toContainText("Data belum bisa dipakai"));
    await restoreDemo(page.request);
  });
});
