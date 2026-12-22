import { expect, test, type APIRequestContext } from "@playwright/test";
import { loginAs } from "./helpers";

// Pesan unknown, aturan jam kirim (B7) dan saklar kirim nyata (B9) di APP_MODE=demo. Tidak ada pesan keluar.
test.describe.configure({ mode: "serial" });
test.setTimeout(120_000);

const demo = async (request: APIRequestContext, path: "crm" | "woowa", data: Record<string, unknown>) => expect((await request.post(`/api/v1/demo/${path}`, { data })).ok()).toBe(true);
const DEFAULT_POLICY = { service: { end_hour: 18, skip_daily_limit: false, max_reminders_per_event: null } };

test.beforeEach(async ({ page }) => {
  await loginAs(page, "Pemilik");
  await demo(page.request, "crm", { action: "reset_clock" });
});
test.afterEach(async ({ page }) => {
  await demo(page.request, "woowa", { action: "script", mode: "accept" });
  await page.request.put("/api/v1/woowa/policy", { data: DEFAULT_POLICY });
  await demo(page.request, "crm", { action: "reset_clock" });
});

test("aturan kirim tersimpan; nomor uji tersamarkan; saklar kirim nyata mati dan tidak bisa dinyalakan di demo", async ({ page }) => {
  await page.goto("/pengaturan");
  const jam = page.getByLabel(/Jam akhir pesan layanan/);
  await expect(jam).toHaveValue("18");
  await jam.selectOption("21");
  await page.getByLabel("Maksimal pengingat per acara").selectOption("2");
  await page.getByLabel(/Nomor uji internal/).fill("0812 3000 0001");
  await page.getByRole("button", { name: "Simpan aturan" }).click();
  await expect(page.getByText(/Tercatat: \+62 812-\*\*\*\*-0001/)).toBeVisible();
  await page.reload();
  await expect(page.getByLabel(/Jam akhir pesan layanan/)).toHaveValue("21");

  const saklar = page.getByRole("list", { name: "Saklar kirim nyata" });
  await expect(saklar.getByText("Kirim nyata: mati").first()).toBeVisible();
  await expect(page.getByText(/Kirim nyata hanya tersedia di mode live/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Nyalakan" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Uji internal" })).toHaveCount(0);
  expect((await page.request.put("/api/v1/woowa/live", { data: { flow_key: "postpurchase", on: true } })).status()).toBe(409);

  await page.goto("/pipeline");
  await expect(page.getByText("Kirim nyata: mati").first()).toBeVisible();
  await page.goto("/peta-produk");
  await expect(page.getByText("Kirim nyata: mati").first()).toBeVisible();

  for (const w of [320, 390]) {
    await page.setViewportSize({ width: w, height: 800 });
    await page.goto("/pengaturan");
    await expect(page.getByRole("list", { name: "Saklar kirim nyata" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `@${w}`).toBeLessThanOrEqual(0);
  }
});

test("pesan belum pasti: pemilik memutuskan, lalu pemulihan dengan sisa yang ditandai tidak pasti", async ({ page }) => {
  await demo(page.request, "woowa", { action: "script", mode: "timeout_lost" });
  await page.goto("/broadcast");
  await page.getByRole("button", { name: "Buat draf" }).click();
  const dlg = page.getByRole("dialog", { name: "Buat draf broadcast" });
  await dlg.getByLabel("Nama broadcast").fill("Promo belum pasti");
  await dlg.getByLabel("Pembeli produk").selectOption({ index: 2 });
  await dlg.getByLabel("Produk yang ditawarkan").selectOption({ index: 5 });
  await dlg.getByLabel(/Tautan penawaran/).fill("https://toko.contoh.test/paket-fiqih");
  await dlg.getByRole("button", { name: "Simpan draf" }).click();
  await expect(page).toHaveURL(/\/broadcast\/[0-9a-f-]{36}/);
  await page.getByRole("button", { name: "Periksa audiens" }).click();
  await page.getByRole("button", { name: "Setujui versi 1" }).click();
  await page.getByRole("button", { name: /Jadwalkan \(Simulasi\)/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Jadwalkan", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Hasil" })).toBeVisible();
  await demo(page.request, "woowa", { action: "advance", minutes: 150 });

  await page.goto("/broadcast");
  const daftar = page.getByRole("list", { name: "Pesan belum pasti" });
  await expect(daftar.getByRole("listitem").first()).toBeVisible();
  // daftar dibatasi 100 baris: hitung total lewat API
  const total = async () => ((await (await page.request.get("/api/v1/woowa/unresolved")).json()) as { total: number }).total;
  const before = await total();
  expect(before).toBeGreaterThan(1);

  await daftar.getByRole("button", { name: "Putuskan" }).first().click();
  const putus = page.getByRole("dialog", { name: "Putuskan status pesan" });
  await putus.getByLabel("Terkirim (sertakan bukti)").check();
  await putus.getByRole("button", { name: "Simpan putusan" }).click();
  await expect(putus.getByText("Isi bukti pesan terkirim.")).toBeVisible();
  await putus.getByRole("textbox", { name: /^Bukti/ }).fill("centang dua di WhatsApp pengirim");
  await putus.getByLabel("Alasan").fill("sudah dicek");
  await putus.getByRole("button", { name: "Simpan putusan" }).click();
  await expect(putus).toBeHidden();
  expect(await total()).toBe(before - 1);

  await page.getByRole("button", { name: "Henti darurat" }).click();
  const stop = page.getByRole("dialog", { name: "Henti darurat pengiriman" });
  await stop.getByLabel("Alasan").fill("Uji pemulihan");
  await stop.getByRole("button", { name: "Hentikan semua pengiriman" }).click();
  await page.getByRole("button", { name: "Pulihkan pengiriman" }).click();
  const rec = page.getByRole("dialog", { name: "Pulihkan pengiriman" });
  await rec.getByLabel("Alasan").fill("Sudah aman");
  await rec.getByLabel(/pembayaran order/).check();
  await rec.getByLabel(/opt-out sudah diverifikasi/).check();
  await rec.getByLabel(/ditandai tidak pasti/).check();
  await rec.getByRole("button", { name: "Buka kembali pengiriman" }).click();
  await expect(page.getByText(/Pengiriman dihentikan/)).toHaveCount(0);
  await expect(daftar.getByText("Ditandai tidak pasti").first()).toBeVisible();
});

// Demo tidak punya saklar menyala, jadi jawaban STALE_QUEUE ditiru di peramban; aturannya diuji di integrasi (R-35).
test("antrean nyata lama: dialog meminta pilihan, bawaan tidak mengirim", async ({ page }) => {
  const sent: (string | undefined)[] = [];
  await page.route("**/api/v1/woowa/recover", async (route) => {
    const body = route.request().postDataJSON() as { stale_queue?: string };
    sent.push(body.stale_queue);
    await route.fulfill(body.stale_queue ? { json: { data: { halted: false, left_unknown: 0 } } } : { status: 409, json: { error: { code: "STALE_QUEUE", message: "3 pesan nyata sudah antre lebih dari 15 menit. Pilih dikirim atau tidak." } } });
  });
  await page.goto("/broadcast");
  await page.getByRole("button", { name: "Henti darurat" }).click();
  const stop = page.getByRole("dialog", { name: "Henti darurat pengiriman" });
  await stop.getByLabel("Alasan").fill("Uji antrean lama");
  await stop.getByRole("button", { name: "Hentikan semua pengiriman" }).click();
  await page.getByRole("button", { name: "Pulihkan pengiriman" }).click();
  const rec = page.getByRole("dialog", { name: "Pulihkan pengiriman" });
  await rec.getByLabel("Alasan").fill("Sudah aman");
  for (const box of await rec.getByRole("checkbox").all()) await box.check();
  await rec.getByRole("button", { name: "Buka kembali pengiriman" }).click();
  const kirim = rec.getByLabel("Kirim antrean lama ke pelanggan.");
  await expect(kirim).not.toBeChecked();
  await rec.getByRole("button", { name: "Buka kembali pengiriman" }).click();
  await expect(rec).toBeHidden();
  expect(sent).toEqual([undefined, "simulate"]);
});
