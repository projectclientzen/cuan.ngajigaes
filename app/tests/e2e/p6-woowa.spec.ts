import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { loginAs } from "./helpers";

// P6 WooWa dan broadcast di APP_MODE=demo (in-memory). Transport tiruan: tidak ada pesan keluar dan tidak ada request ke penyedia.
test.describe.configure({ mode: "serial" });
test.setTimeout(120_000);

async function reset(request: APIRequestContext) {
  expect((await request.post("/api/v1/demo/crm", { data: { action: "reset_clock" } })).ok()).toBe(true);
}

/** Catat semua request keluar dari halaman; hanya asal aplikasi yang boleh. */
function watchOutbound(page: Page): string[] {
  const outbound: string[] = [];
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (!["localhost", "127.0.0.1"].includes(u.hostname) && u.protocol.startsWith("http")) outbound.push(r.url());
  });
  return outbound;
}

async function createDraft(page: Page, name: string) {
  await page.getByRole("button", { name: "Buat draf" }).click();
  const dlg = page.getByRole("dialog", { name: "Buat draf broadcast" });
  await dlg.getByLabel("Nama broadcast").fill(name);
  await dlg.getByLabel("Pembeli produk").selectOption({ index: 2 });
  await dlg.getByLabel("Produk yang ditawarkan").selectOption({ index: 5 });
  await dlg.getByLabel(/Tautan penawaran/).fill("https://toko.contoh.test/paket-fiqih");
  await dlg.getByRole("button", { name: "Simpan draf" }).click();
  await expect(page).toHaveURL(/\/broadcast\/[0-9a-f-]{36}/);
  await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
}

test.describe("Broadcast (pemilik)", () => {
  test.beforeEach(async ({ page }) => {
    await loginAs(page, "Pemilik");
    await reset(page.request);
  });

  test("F12: draf → periksa audiens → setujui → jadwalkan (klik ganda satu pekerjaan) → hasil; tanpa request keluar", async ({ page }) => {
    const outbound = watchOutbound(page);
    await page.goto("/broadcast");
    await expect(page.getByRole("heading", { name: "Broadcast", level: 1 })).toBeVisible();
    await expect(page.getByText("Belum ada draf.")).toBeVisible();
    await expect(page.getByText("Kontak tercatat")).toBeVisible();
    await expect(page.getByRole("link", { name: /Buka editor/ }).first()).toBeVisible();
    await createDraft(page, "Promo paket fiqih");

    // tinjau
    await page.getByRole("button", { name: "Periksa audiens" }).click();
    const table = page.getByRole("table", { name: "Rincian audiens" });
    await expect(table).toBeVisible();
    await expect(page.getByText(/Jumlah cocok/)).toBeVisible();
    const initial = Number((await table.locator("tr").first().locator("td").innerText()).replace(/\D/g, ""));
    expect(initial).toBeGreaterThan(50);
    await expect(page.getByText("Nama kosong")).toBeVisible();
    await expect(page.getByText(/pesan diblokir/)).toBeVisible();

    // persetujuan terikat versi
    await page.getByRole("button", { name: "Setujui versi 1" }).click();
    await expect(page.getByText(/penerima dibekukan/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Setujui versi 1" })).toHaveCount(0);

    // jadwal dengan konfirmasi akhir yang menyebut mode
    await page.getByRole("button", { name: /Jadwalkan \(Simulasi\)/ }).click();
    const confirm = page.getByRole("dialog", { name: /Konfirmasi jadwal · Simulasi/ });
    await expect(confirm.getByText(/hanya direkam oleh transport tiruan/)).toBeVisible();
    const btn = confirm.getByRole("button", { name: "Jadwalkan", exact: true });
    await Promise.all([btn.dblclick(), page.waitForResponse((r) => r.url().includes("/schedule"))]);
    await expect(page.getByRole("heading", { name: "Hasil" })).toBeVisible();
    const id = page.url().split("/").pop()!;
    const detail = (await (await page.request.get(`/api/v1/broadcasts/${id}`)).json()) as { broadcast: { stats: Record<string, number>; status: string } };
    const total = Object.values(detail.broadcast.stats).reduce((a, b) => a + b, 0) - (detail.broadcast.stats.held ?? 0);
    expect(total).toBeGreaterThan(20);
    // klik ganda: tidak ada pesan ganda
    const msgs = (await (await page.request.get(`/api/v1/broadcasts/${id}/messages?limit=100`)).json()) as { total: number };
    expect(msgs.total).toBe(total);
    await expect(page.getByText(/Ditahan|Masuk antrean/).first()).toBeVisible();

    // kirim: jam demo 07.20 → 09.30 WIB
    await page.getByRole("button", { name: "Majukan 1 jam" }).click();
    await page.getByRole("button", { name: "Majukan 1 jam" }).click();
    await expect(page.getByText("Diterima penyedia", { exact: true }).first()).toBeVisible();
    await expect(page.getByText(/Bukti sampai tidak tersedia/).first()).toBeVisible();
    // callback "sampai" memberi bukti
    await page.getByRole("button", { name: "Simulasi: sampai" }).first().click();
    await expect(page.getByText("Sampai", { exact: true }).first()).toBeVisible();
    expect(outbound).toEqual([]);
  });

  test("STOP dari balasan menghentikan antrean; opt-out terlihat di hasil", async ({ page }) => {
    await page.goto("/broadcast");
    await createDraft(page, "Promo STOP");
    await page.getByRole("button", { name: "Periksa audiens" }).click();
    await page.getByRole("button", { name: "Setujui versi 1" }).click();
    await page.getByRole("button", { name: /Jadwalkan \(Simulasi\)/ }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Jadwalkan", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Hasil" })).toBeVisible();
    await page.getByRole("button", { name: "Simulasi: STOP" }).first().click();
    await expect(page.getByText("Diblokir", { exact: true }).first()).toBeVisible();
    await expect(page.getByText("Penerima berhenti (STOP) atau izin dicabut").first()).toBeVisible();
  });

  test("henti darurat menahan pengiriman dan pemulihan membutuhkan tiga konfirmasi", async ({ page }) => {
    await page.goto("/broadcast");
    await page.getByRole("button", { name: "Henti darurat" }).click();
    const dlg = page.getByRole("dialog", { name: "Henti darurat pengiriman" });
    await dlg.getByLabel("Alasan").fill("Uji henti darurat");
    await dlg.getByRole("button", { name: "Hentikan semua pengiriman" }).click();
    await expect(page.getByText(/Pengiriman dihentikan: Uji henti darurat/)).toBeVisible();
    await page.getByRole("button", { name: "Pulihkan pengiriman" }).click();
    const rec = page.getByRole("dialog", { name: "Pulihkan pengiriman" });
    await rec.getByLabel("Alasan").fill("Sudah aman");
    await rec.getByRole("button", { name: "Buka kembali pengiriman" }).click();
    await expect(rec.getByText(/Centang ketiga konfirmasi/)).toBeVisible();
    for (const c of await rec.getByRole("checkbox").all()) await c.check();
    await rec.getByRole("button", { name: "Buka kembali pengiriman" }).click();
    await expect(page.getByText(/Pengiriman dihentikan/)).toHaveCount(0);
  });

  test("F15: tanpa scroll horizontal pada 320, 390 dan 768 piksel (daftar dan detail)", async ({ page }) => {
    await page.goto("/broadcast");
    await createDraft(page, "Promo responsif");
    const id = page.url().split("/").pop()!;
    await page.getByRole("button", { name: "Periksa audiens" }).click();
    await expect(page.getByRole("table", { name: "Rincian audiens" })).toBeVisible();
    for (const w of [320, 390, 768]) {
      await page.setViewportSize({ width: w, height: 800 });
      for (const path of ["/broadcast", `/broadcast/${id}`]) {
        await page.goto(path);
        await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
        const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(over, `${path} @${w}`).toBeLessThanOrEqual(0);
      }
    }
  });
});

test.describe("Broadcast (peran)", () => {
  test("CS menyiapkan draf tetapi tidak dapat menyetujui; marketing dan pengamat ditolak", async ({ page }) => {
    await loginAs(page, "Pemilik");
    await reset(page.request); // kontrol demo hanya untuk pemilik
    await loginAs(page, "Customer Service");
    await page.goto("/broadcast");
    await expect(page.getByRole("button", { name: "Buat draf" })).toBeVisible();
    await createDraft(page, "Draf CS");
    await page.getByRole("button", { name: "Periksa audiens" }).click();
    await expect(page.getByText(/Hanya pemilik yang dapat menyetujui/)).toBeVisible();
    await expect(page.getByRole("button", { name: /Setujui versi/ })).toHaveCount(0);
    const id = page.url().split("/").pop()!;
    const r = await page.request.post(`/api/v1/broadcasts/${id}/approve`, { data: { revision: 1, version: 1 } });
    expect(r.status()).toBe(403);
    // CS tidak melihat kontrol simulasi pemilik
    await expect(page.getByText("Kontrol simulasi")).toHaveCount(0);

    for (const role of ["Marketing", "Pengamat"] as const) {
      await loginAs(page, role);
      await page.goto("/broadcast");
      await expect(page.getByRole("heading", { name: "Akses dibatasi" })).toBeVisible();
      expect((await page.request.get("/api/v1/broadcasts")).status()).toBe(403);
    }
  });
});
