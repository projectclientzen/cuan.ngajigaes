// Peta Produk dan after-sales pada mode demo: klik setiap elemen baru, per peran, desktop dan ponsel.
// BUKTI_AFTERSALES=1 menulis screenshot ke bukti/after-sales/.
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { fontsReady, loginAs } from "./helpers";

test.describe.configure({ mode: "serial" });

const DIR = path.resolve(__dirname, "../../../bukti/after-sales");
const shot = async (page: Page, name: string) => {
  if (!process.env.BUKTI_AFTERSALES) return;
  await fontsReady(page);
  // Dialog hanya sebatas viewport; animasi dimatikan agar tidak terfoto setengah jalan.
  const dialog = await page.getByRole("dialog").isVisible();
  await page.screenshot({ path: path.join(DIR, `${name}.png`), fullPage: !dialog, animations: "disabled" });
};
const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

const errors: string[] = [];
test.beforeEach(async ({ page }) => {
  page.on("pageerror", (e) => errors.push(e.message));
  // Pelanggaran CSP (mis. zod memakai eval di browser) ikut dihitung sebagai galat halaman.
  await page.addInitScript(() => document.addEventListener("securitypolicyviolation", (e) => console.error(`CSP ${e.violatedDirective} ${e.blockedURI}`)));
  page.on("console", (m) => {
    if (m.text().startsWith("CSP ")) errors.push(`${page.url()}: ${m.text()}`);
  });
});
test.afterAll(async ({ browser, baseURL }) => {
  const page = await browser.newPage({ baseURL });
  await loginAs(page);
  await page.request.post("/api/v1/demo/crm", { data: { action: "reset_clock" } });
  await page.close();
});

test("diagram, angka, garis, simulasi dan ganti tema", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginAs(page);
  await page.request.post("/api/v1/demo/crm", { data: { action: "reset_clock" } });
  await page.getByRole("complementary", { name: "Navigasi utama" }).getByRole("link", { name: "Peta Produk" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Peta Produk" })).toBeVisible();
  const diagram = page.getByRole("group", { name: "Diagram tangga produk Pernikahan (contoh)" });
  await expect(diagram).toBeVisible();
  await expect(page.getByText("tidak ada pesan yang dikirim")).toBeVisible();
  await noOverflow(page);
  await shot(page, "peta-desktop-1440");

  await diagram.getByRole("button", { name: /ke Kelas Jodoh/ }).click();
  const detail = page.getByRole("dialog");
  await expect(detail.getByText("Pemilik produk asal")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(detail).toBeHidden();

  await page.getByRole("button", { name: "Simulasikan" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Jalankan" }).click();
  await expect(page.getByRole("dialog").getByRole("listitem").first()).toContainText("prioritas 1");
  await shot(page, "simulasi-desktop-1440");
  await page.keyboard.press("Escape");

  await page.getByLabel("Ditawari dari").fill("2026-12-05");
  await expect(page.getByRole("table")).toBeVisible();

  await page.getByRole("tab", { name: "Fikih (contoh)" }).click();
  await expect(page.getByRole("group", { name: "Diagram tangga produk Fikih (contoh)" })).toBeVisible();
});

test("pemilik: tema baru, siklus ditolak, simpan, aktifkan, versi baru, arsipkan", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginAs(page);
  await page.goto("/peta-produk");
  await page.getByRole("button", { name: "Tema baru" }).first().click();
  await page.getByLabel("Nama tema").fill("Uji e2e");
  await page.getByRole("button", { name: "Buat tema" }).click();
  await expect(page.getByText("Tema dibuat.")).toBeVisible();
  await expect(page.getByRole("tab", { name: "Uji e2e" })).toHaveAttribute("aria-selected", "true");

  const addRung = async (source: number, target: number) => {
    await page.getByRole("button", { name: "Anak tangga", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Produk asal").selectOption({ index: source });
    await dialog.getByLabel(/^Ditawari/).selectOption({ index: target });
    await dialog.getByRole("button", { name: "Pakai" }).click();
  };
  await page.getByRole("button", { name: "Ubah draf" }).first().click();
  await addRung(1, 2);
  await addRung(2, 1);
  await page.getByRole("button", { name: "Simpan draf" }).click();
  await expect(page.getByText("Belum bisa diaktifkan.")).toBeVisible();
  await expect(page.getByText("Yang perlu diperbaiki:")).toBeVisible();
  await shot(page, "siklus-desktop-1440");

  const activate = async () => {
    await page.getByRole("button", { name: "Aktifkan draf" }).click();
    await page.getByRole("dialog").getByLabel("Alasan").fill("uji e2e");
    await page.getByRole("dialog").getByRole("button", { name: "Aktifkan" }).click();
  };
  await activate();
  await expect(page.getByText("Aktivasi ditolak.")).toBeVisible();

  // Hapus anak tangga yang membuat siklus, lalu aktifkan.
  await page.getByRole("button", { name: "Ubah draf" }).click();
  await page.getByRole("group", { name: "Diagram tangga produk Uji e2e" }).getByRole("button", { name: / ke / }).last().click();
  await page.getByRole("dialog").getByRole("button", { name: "Hapus" }).click();
  await page.getByRole("button", { name: "Simpan draf" }).click();
  await expect(page.getByText(/Draf v1 tersimpan\.$/)).toBeVisible();
  await activate();
  await expect(page.getByText("Versi 1 aktif.")).toBeVisible();

  await page.getByRole("button", { name: "Ubah draf" }).click();
  await page.getByRole("button", { name: "Batal" }).click();
  await page.getByRole("button", { name: "Ubah draf" }).click();
  await page.getByRole("button", { name: "Simpan draf" }).click();
  await page.getByRole("tab", { name: "Draf v2" }).click();
  await expect(page.getByText("Draf v2", { exact: true }).first()).toBeVisible();
  await page.getByRole("tab", { name: "Aktif v1" }).click();

  await page.getByRole("button", { name: "Arsipkan" }).click();
  await page.getByRole("dialog").getByLabel("Alasan").fill("uji e2e selesai");
  await page.getByRole("dialog").getByRole("button", { name: "Arsipkan" }).click();
  await expect(page.getByText("Tema diarsipkan.")).toBeVisible();
  await expect(page.getByRole("tab", { name: "Uji e2e" })).toHaveCount(0);
});

test("izin per peran", async ({ page }) => {
  await loginAs(page, "Marketing");
  await page.goto("/peta-produk");
  await expect(page.getByRole("button", { name: "Ubah draf" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Arsipkan" })).toHaveCount(0);
  const activate = { data: { revision: 1, reason: "uji izin" } };
  const anyId = "00000000-0000-4000-8000-000000000000";
  expect((await page.request.post(`/api/v1/product-maps/${anyId}/activate`, activate)).status()).toBe(403);

  await loginAs(page, "Customer Service");
  expect((await page.request.post("/api/v1/product-maps", { data: { name: "Coba CS", description: "" } })).status()).toBe(403);
  expect((await page.request.post(`/api/v1/product-maps/${anyId}/activate`, activate)).status()).toBe(403);
  await page.goto("/peta-produk");
  await expect(page.getByRole("button", { name: "Simulasikan" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Ubah draf" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Tema baru" })).toHaveCount(0);

  await loginAs(page, "Pengamat");
  await page.goto("/peta-produk");
  await expect(page.getByRole("heading", { level: 1, name: "Peta Produk" })).toBeVisible();
  await expect(page.getByRole("table")).toBeVisible();
  for (const name of ["Simulasikan", "Ubah draf", "Tema baru", "Arsipkan"]) await expect(page.getByRole("button", { name })).toHaveCount(0);
  const body = await (await page.request.get("/api/v1/product-maps")).json();
  expect(body.templates).toEqual([]);
  expect(JSON.stringify(body)).not.toContain("tawaran_upsell");

  await loginAs(page, "Keuangan");
  await page.goto("/peta-produk");
  await expect(page.getByRole("heading", { name: "Akses dibatasi" })).toBeVisible();
  expect((await page.request.get("/api/v1/product-maps")).status()).toBe(403);
});

test("impor tag (pratinjau lalu terapkan) dan simulasi balasan WA", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginAs(page);
  await page.goto("/kontak");
  const first = page.locator('a[href^="/kontak/"]').first();
  const href = (await first.getAttribute("href"))!;
  const id = href.split("/").pop()!;
  await page.getByRole("button", { name: "Impor tag" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("button", { name: "Periksa" })).toBeDisabled();
  await dialog.getByLabel("Atau tempel isinya").fill(`contact_id,tag\n${id},webinar-hadir:pranikah\ntidak-ada,webinar-hadir:pranikah`);
  await dialog.getByRole("button", { name: "Periksa" }).click();
  await expect(dialog.getByText("Pratinjau: 2 baris, 1 tag akan ditambahkan")).toBeVisible();
  await expect(dialog.getByRole("list", { name: "Baris tidak cocok" })).toContainText("Kontak tidak ditemukan");
  await shot(page, "impor-tag-desktop-1440");
  await dialog.getByRole("button", { name: "Terapkan" }).click();
  await expect(dialog.getByText("Diterapkan: 2 baris, 1 tag ditambahkan")).toBeVisible();
  await page.keyboard.press("Escape");

  await page.goto(href);
  await page.getByRole("button", { name: "Simulasikan balasan WA" }).click();
  await expect(page.getByText("Balasan disimulasikan.")).toBeVisible();
  await page.goto("/tugas");
  await expect(page.getByText("Balas pelanggan").first()).toBeVisible();
});

test("templat webinar: isi tiga jadwal di editor lalu aktifkan", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginAs(page);
  await page.goto("/pipeline");
  await page.getByRole("button", { name: "Buat alur" }).click();
  const dlg = page.getByRole("dialog", { name: "Buat alur" });
  await dlg.getByLabel("Nama alur").fill("Webinar uji");
  await dlg.getByLabel("Mulai dari").selectOption({ label: "Templat: After-sales webinar (contoh)" });
  await dlg.getByLabel("Produk asal").selectOption({ label: "Webinar Pranikah (contoh)" });
  await expect(dlg.getByLabel("Produk tujuan")).toHaveCount(0);
  await dlg.getByRole("button", { name: "Buat draf" }).click();
  await expect(page).toHaveURL(/\/editor$/);

  const nav = page.getByRole("region", { name: "Daftar blok" });
  const props = page.getByRole("complementary", { name: "Properti blok" });
  for (const [label, at, late] of [["Tunggu H-1", "2026-12-20T10:00", "480"], ["Tunggu 1 jam", "2026-12-21T18:00", "45"], ["Tunggu 2 jam", "2026-12-21T21:00", ""]] as const) {
    await nav.getByRole("button", { name: new RegExp(label) }).click();
    await props.getByLabel(/Tanggal dan jam|Waktu|Pada/).last().fill(at);
    await expect(props.getByLabel("Batas terlambat (menit)")).toHaveValue(late);
  }
  await expect(page.getByRole("status").filter({ hasText: /Tersimpan/ })).toBeVisible({ timeout: 8000 });
  await page.getByRole("button", { name: "Tinjau versi" }).click();
  await page.getByRole("dialog", { name: "Tinjau versi" }).getByRole("button", { name: "Aktifkan versi 1" }).click();
  await expect(page.getByText(/Versi 1 diaktifkan/)).toBeVisible();
  await nav.getByRole("button", { name: /Tunggu H-1/ }).click();
  await shot(page, "editor-webinar-desktop-1440");
});

test("ponsel 390: daftar bertingkat tanpa gulir samping", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await loginAs(page);
  await page.request.post("/api/v1/demo/crm", { data: { action: "reset_clock" } });
  await page.goto("/peta-produk");
  await expect(page.getByRole("table")).toBeVisible();
  await expect(page.getByRole("group", { name: /Diagram tangga produk/ })).toBeHidden();
  const card = page.getByRole("button", { name: /Kelas Jodoh/ }).first();
  await expect(card).toBeVisible();
  expect((await card.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await noOverflow(page);
  await shot(page, "peta-ponsel-390");
  await card.click();
  await expect(page.getByRole("dialog").getByText("Pemilik produk asal")).toBeVisible();
  await shot(page, "detail-anak-tangga-ponsel-390");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Ubah draf" }).click();
  await page.getByRole("button", { name: /Kelas Jodoh/ }).first().click();
  await expect(page.getByRole("dialog").getByLabel("Produk asal")).toBeVisible();
  await noOverflow(page);
  await shot(page, "ubah-anak-tangga-ponsel-390");
  expect(errors).toEqual([]);
});
