import fs from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { fontsReady, loginAs, restoreDemo } from "./helpers";

// Fase A (A2 alarm, A3 retensi dan hapus data): perilaku di Pengaturan dan detail kontak, mode demo. Tanpa pesan keluar.
// Bukti visual ke bukti/faseA-ops/ pada 1440x1120 dan 390x844.
test.describe.configure({ mode: "serial" });
test.setTimeout(120_000);

const DIR = path.resolve(__dirname, "../../../bukti/faseA-ops");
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

const noHScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);

test.afterEach(async ({ page }) => {
  await restoreDemo(page.request);
});

test("Pengaturan: alarm Meta tertunda muncul sekali, riwayat tercatat, pulih menutup alarm", async ({ page }) => {
  await loginAs(page, "Pemilik");
  await page.goto("/pengaturan");
  const alarm = page.getByTestId("panel-alarm");
  await expect(alarm).toBeVisible();
  await expect(alarm.getByTestId("alarm-kosong")).toBeVisible();
  await expect(alarm.getByText(/Kanal luar tidak dipakai\. Alarm kritis tampil sebagai pita merah/)).toBeVisible();
  await expect(alarm.getByText(/menunggu keputusan pemilik/)).toHaveCount(0);
  await page.getByRole("button", { name: "Simulasikan Meta tertunda" }).click();
  await expect(page.getByRole("button", { name: "Pulihkan simulasi Meta" })).toBeVisible();
  await page.reload();
  await expect(alarm.getByTestId("alarm-aktif")).toBeVisible();
  await alarm.getByRole("button", { name: "Evaluasi sekarang" }).click();
  await page.reload();
  await expect(alarm.getByTestId("alarm-riwayat").getByText(/Alarm · Meta/)).toHaveCount(1);
  await shot(page, "pengaturan-alarm", async (p) => {
    await p.goto("/pengaturan");
    await expect(p.getByTestId("panel-alarm").getByTestId("alarm-aktif")).toBeVisible();
  });
  await page.getByRole("button", { name: "Pulihkan simulasi Meta" }).click();
  await page.reload();
  await expect(alarm.getByTestId("alarm-kosong")).toBeVisible();
  await expect(alarm.getByTestId("alarm-riwayat").getByText(/Pulih · Meta/)).toBeVisible();
});

test("Pengaturan: retensi menampilkan usulan, pratinjau tidak mengubah data, nilai di bawah batas ditolak, simpan = keputusan pemilik", async ({ page }) => {
  await loginAs(page, "Pemilik");
  await page.goto("/pengaturan");
  const panel = page.getByTestId("panel-retensi");
  await expect(panel).toBeVisible();
  await expect(panel.getByText(/Usulan, menunggu keputusan pemilik/)).toBeVisible();
  await expect(panel.getByTestId("retensi-webhook_payload")).toHaveText("30 hari");
  await panel.getByRole("button", { name: /Pratinjau/ }).click();
  await expect(panel.getByText(/Akan terkena sekarang: 0/).first()).toBeVisible();
  await shot(page, "pengaturan-retensi", async (p) => {
    await p.goto("/pengaturan");
    await expect(p.getByTestId("panel-retensi")).toBeVisible();
  });
  await page.setViewportSize({ width: 1440, height: 1120 });
  await panel.getByRole("button", { name: "Ubah masa simpan" }).click();
  const dlg = page.getByRole("dialog", { name: "Ubah masa simpan data" });
  const live = dlg.getByLabel(/Payload live/);
  await live.fill("1");
  await dlg.getByRole("button", { name: "Simpan keputusan" }).click();
  // input type=number min=3: pengendali browser menolak; server juga menolak bila dilewati
  await expect(dlg).toBeVisible();
  const res = await page.request.put("/api/v1/privacy/retention", { data: { policy: { webhook_payload: 30, inbox_rows: 365, live_payload: 1, message_history: 365, inactive_phone: 730, audit_log: 730, export_files: 7, job_history: 30, alert_history: 180 } } });
  expect(res.status()).toBe(422);
  await live.fill("5");
  await dlg.getByRole("button", { name: "Simpan keputusan" }).click();
  await expect(dlg).toBeHidden();
  await expect(panel.getByText("Diputuskan pemilik")).toBeVisible();
  await expect(panel.getByTestId("retensi-live_payload")).toHaveText("5 hari");
});

test("detail kontak: hapus data pelanggan (alasan wajib), nama diganti, tercatat di Pengaturan", async ({ page }) => {
  await loginAs(page, "Pemilik");
  const list = await (await page.request.get("/api/v1/contacts?limit=5")).json();
  const id = (list.items as { id: string }[])[0]!.id;
  await page.goto(`/kontak/${id}`);
  await page.getByTestId("btn-data-pribadi").click();
  const dlg = page.getByRole("dialog", { name: "Koreksi atau hapus data pelanggan" });
  await dlg.getByLabel("Tindakan").selectOption("erase");
  const submit = dlg.getByRole("button", { name: "Hapus data" });
  await expect(submit).toBeDisabled();
  await dlg.getByLabel(/Alasan/).fill("singkat");
  await dlg.getByLabel(/Saya paham/).check();
  await expect(submit).toBeDisabled();
  await dlg.getByLabel(/Alasan/).fill("permintaan pelanggan lewat email 17 Desember");
  await shot(page, "kontak-hapus-data", async (p) => {
    await p.goto(`/kontak/${id}`);
    await p.getByTestId("btn-data-pribadi").click();
    const d = p.getByRole("dialog", { name: "Koreksi atau hapus data pelanggan" });
    await d.getByLabel("Tindakan").selectOption("erase");
    await d.getByLabel(/Alasan/).fill("permintaan pelanggan lewat email 17 Desember");
    await d.getByLabel(/Saya paham/).check();
  });
  await page.setViewportSize({ width: 1440, height: 1120 });
  await page.goto(`/kontak/${id}`);
  await page.getByTestId("btn-data-pribadi").click();
  await dlg.getByLabel("Tindakan").selectOption("erase");
  await dlg.getByLabel(/Alasan/).fill("permintaan pelanggan lewat email 17 Desember");
  await dlg.getByLabel(/Saya paham/).check();
  await dlg.getByRole("button", { name: "Hapus data" }).click();
  await expect(dlg).toBeHidden();
  await expect(page.getByRole("heading", { name: "Pelanggan dihapus" }).first()).toBeVisible();
  await shot(page, "pengaturan-permintaan-data", async (p) => {
    await p.goto("/pengaturan");
    await expect(p.getByTestId("permintaan-daftar")).toBeVisible();
  });
  await expect(page.getByTestId("permintaan-daftar").getByText(/Hapus data · permintaan pelanggan/)).toHaveCount(1);
  // kembalikan CRM demo ke keadaan awal agar spesifikasi lain tidak melihat kontak yang sudah dihapus
  await page.request.post("/api/v1/demo/crm", { data: { action: "reset_clock" } });
});

test("CS tidak melihat Pengaturan dan tidak punya tombol hapus data; ponsel 390 tanpa scroll horizontal", async ({ page }) => {
  await loginAs(page, "Customer Service");
  await page.goto("/pengaturan");
  await expect(page.getByTestId("panel-retensi")).toHaveCount(0);
  expect((await page.request.get("/api/v1/privacy/requests")).status()).toBe(403);
  expect((await page.request.post("/api/v1/privacy/requests", { data: { contact_id: "00000000-0000-4000-8000-000000000001", kind: "erase", reason: "percobaan oleh CS" } })).status()).toBe(403);
  const list = await (await page.request.get("/api/v1/contacts?limit=3")).json();
  await page.goto(`/kontak/${(list.items as { id: string }[])[0]!.id}`);
  await expect(page.getByTestId("btn-data-pribadi")).toHaveCount(0);
  await loginAs(page, "Pemilik");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/pengaturan");
  await expect(page.getByTestId("panel-retensi")).toBeVisible();
  await noHScroll(page);
});
