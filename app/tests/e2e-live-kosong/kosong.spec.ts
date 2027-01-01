// Produksi kosong: pemilik masuk lewat alur nyata lalu membuka semua halaman (desktop dan ponsel). Gagal bila ada galat
// server (log web/worker, respons ≥ 400 dari API, halaman galat) atau galat klien (pageerror, console.error).
// Lalu data minimal diisikan (isi.ts) dan angka di Ringkasan serta Iklan diperiksa.
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { base32Decode, totp } from "../../src/server/auth-mfa";
import { LOGIN } from "./akun";

const dir = process.env.NG_KOSONG_DIR!;
const BARU = "kopi-tubruk-pagi-live-77";
const workers: ChildProcess[] = [];
let logWorker = "";

test.beforeAll(({}, info) => {
  const url = new URL((info.config.metadata as { env: { DATABASE_URL: string } }).env.DATABASE_URL);
  url.username = "ngajigaes_worker";
  url.password = process.env.NG_KOSONG_PW_WORKER!;
  const env = { ...process.env, ...(info.config.metadata as { env: Record<string, string> }).env, DATABASE_URL: url.toString() };
  for (const f of ["workers/index.ts", "workers/crm.ts", "workers/woowa.ts"]) {
    const p = spawn("node", ["--import", "tsx", f], { env });
    p.stdout!.on("data", (d) => (logWorker += d));
    p.stderr!.on("data", (d) => (logWorker += d));
    workers.push(p);
  }
});
test.afterAll(() => {
  for (const p of workers) p.kill("SIGTERM");
});

const AWAL = ["/ringkasan", "/keuangan", "/target", "/produk", "/iklan", "/di-luar-iklan", "/kontak", "/pipeline", "/peta-produk", "/broadcast", "/data", "/pengaturan"];
const TAMBAHAN = ["/iklan?level=campaign", "/iklan?level=adset", "/data?status=pending", "/masuk/sandi"];

async function tenang(page: Page) {
  // SSE menahan "networkidle"; tunggu kerangka pemuatan hilang.
  await page.waitForLoadState("load");
  await page.waitForTimeout(400);
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0, { timeout: 15_000 }).catch(() => undefined);
}

test("produksi kosong: semua halaman tampil tanpa galat, lalu angka dari tabel tampil", async ({ page }, info) => {
  const galat: string[] = [];
  let di = "";
  page.on("pageerror", (e) => galat.push(`${di} pageerror: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && galat.push(`${di} console: ${m.text()}`));
  page.on("response", async (r) => {
    const u = new URL(r.url());
    if (r.status() >= 400 && di) galat.push(`${di} HTTP ${r.status()} ${u.pathname}${u.search} ${(await r.text().catch(() => "")).slice(0, 200)}`);
  });

  const masuk = async (sandi: string) => {
    await page.goto("/masuk");
    await page.getByLabel("Login").fill(LOGIN);
    await page.getByLabel("Sandi", { exact: true }).fill(sandi);
    await page.getByRole("button", { name: "Masuk" }).click();
  };
  const sementara = readFileSync(join(dir, "sandi"), "utf8");
  await masuk(sementara);
  await expect(page).toHaveURL(/\/masuk\/sandi$/);
  await page.getByLabel("Sandi sementara").fill(sementara);
  await page.getByLabel("Sandi baru", { exact: true }).fill(BARU);
  await page.getByLabel("Ulangi sandi baru").fill(BARU);
  await page.getByRole("button", { name: "Simpan sandi baru" }).click();
  await expect(page).toHaveURL(/\/masuk\/mfa$/);
  await page.getByRole("button", { name: "Mulai pendaftaran" }).click();
  const secret = base32Decode((await page.getByLabel("Kunci rahasia autentikator").innerText()).trim());
  await page.getByLabel("Kode 6 digit untuk konfirmasi").fill(totp(secret, Date.now()));
  await page.getByRole("button", { name: "Konfirmasi dan aktifkan" }).click();
  await expect(page.getByRole("list", { name: "Kode cadangan" })).toBeVisible();
  await page.getByRole("link", { name: "Kembali ke dashboard" }).click();
  await expect(page).toHaveURL(/\/ringkasan$/);

  // Tulis sebagai peran web: target bulan berjalan (belum ada), koneksi Scalev dan satu biaya.
  di = "[tulis]";
  await page.goto("/target");
  await page.getByRole("button", { name: "Atur target" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel(/Target/).first().fill("25000000");
  await dialog.getByRole("button", { name: /Simpan/ }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("button", { name: "Atur target" })).toHaveCount(0);

  await page.goto("/pengaturan");
  await expect(page.getByRole("button", { name: /Simulasikan Meta/ })).toHaveCount(0);
  await page.getByLabel("ID toko Scalev").fill("1234567");
  await page.getByRole("button", { name: "Simpan koneksi Scalev" }).click();
  await expect(page.getByText("Koneksi Scalev disimpan")).toBeVisible();

  await page.goto("/keuangan?tab=biaya");
  await page.getByRole("button", { name: /Catat biaya/ }).first().click();
  await dialog.getByLabel(/Jumlah|Nominal/).fill("150000");
  await dialog.getByLabel("Referensi atau bukti").fill("INV-UJI-1");
  await dialog.getByRole("button", { name: "Simpan biaya" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("150.000").first()).toBeVisible();

  // Jelajah: menu + setiap tautan internal yang muncul (detail produk, tab, dsb).
  const antre = [...AWAL, ...TAMBAHAN];
  const dikunjungi: string[] = [];
  const buka = async (path: string, lebar: string) => {
    di = `[${lebar} ${path}]`;
    const r = await page.goto(path);
    await tenang(page);
    if ((r?.status() ?? 0) >= 400) galat.push(`${di} status ${r!.status()}`);
    const teks = await page.locator("body").innerText();
    const rusak = teks.match(/This page couldn.t load|A server error occurred|Application error|Internal Server Error|belum tersedia pada mode ini|Data gagal dimuat|Gagal memuat[^\n]*/);
    if (rusak) galat.push(`${di} halaman galat: ${rusak[0]}`);
    if (lebar === "ponsel") {
      const w = await page.evaluate(() => document.documentElement.scrollWidth);
      if (w > 390) galat.push(`${di} melebar ${w}px`);
    }
    if (process.env.NG_KOSONG_SHOT) await page.screenshot({ path: join(process.env.NG_KOSONG_SHOT, `${lebar}${path.replace(/[^a-z0-9]+/gi, "-")}.png`), fullPage: true });
  };
  await page.setViewportSize({ width: 1280, height: 800 });
  while (antre.length && dikunjungi.length < 60) {
    const path = antre.shift()!;
    if (dikunjungi.includes(path)) continue;
    dikunjungi.push(path);
    await buka(path, "desktop");
    for (const href of await page.locator('a[href^="/"]').evaluateAll((as) => as.map((a) => a.getAttribute("href")!))) {
      if (!/^\/(masuk|api)/.test(href) && !dikunjungi.includes(href) && !antre.includes(href)) antre.push(href);
    }
  }
  await page.setViewportSize({ width: 390, height: 844 });
  for (const path of dikunjungi) await buka(path, "ponsel");
  di = "";
  console.log(`Halaman dibuka: ${dikunjungi.join(" ")}`);

  // Data masuk: 1 order lunas Rp150.000 dan belanja Meta Rp50.000 hari ini; target Rp25.000.000 sudah diisi lewat layar.
  const envDb = (info.config.metadata as { env: Record<string, string> }).env;
  execFileSync("npx", ["tsx", "tests/e2e-live-kosong/isi.ts"], { env: { ...process.env, ...envDb }, stdio: "pipe" });
  const CDN = "https://cdn.scalev.id/**";
  await page.route(CDN, (r) => r.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="31" height="41"><rect width="31" height="41" fill="#0c6453"/></svg>' }));
  for (const [lebar, width, height] of [["desktop", 1280, 800], ["ponsel", 390, 844]] as const) {
    await page.setViewportSize({ width, height });
    await buka("/ringkasan", lebar);
    const ringkasan = page.locator("main");
    for (const angka of [/Omzet lunas\s+Rp150\.000/, /Belanja iklan\s+Rp50\.000/, /Gross profit\s+Rp100\.000/, /Rp25\.000\.000/]) {
      await expect(ringkasan).toContainText(angka, { useInnerText: true });
    }
    // Judul kartu mengikuti bulan WIB berjalan (dulu tertulis mati "Desember").
    await expect(page.getByRole("heading", { name: `Target ${new Intl.DateTimeFormat("id-ID", { month: "long", timeZone: "Asia/Jakarta" }).format(new Date())}` })).toBeVisible();
    await expect(page.getByText("Belum ada data. Hubungkan Scalev")).toHaveCount(0);
    await expect(ringkasan).toContainText("Kurang Rp24.850.000", { useInnerText: true }); // Rp25.000.000 − omzet Rp150.000
    await expect(ringkasan).not.toContainText("/ hari");
    await buka("/target", lebar);
    await expect(page.locator("main")).toContainText("Kurang Rp24.850.000", { useInnerText: true });
    const pnl = page.getByRole("table", { name: "PnL harian per tanggal WIB" });
    // Baris teratas = hari ini (WIB): omzet Rp150.000, Meta Rp50.000, gross profit Rp100.000.
    const hariIni = pnl.getByRole("row").nth(1);
    await expect(hariIni).toContainText("berjalan");
    await expect(hariIni.getByRole("cell").nth(1)).toHaveText("Rp150.000");
    await expect(hariIni.getByRole("cell").nth(2)).toHaveText("Rp50.000");
    await expect(hariIni.getByRole("cell").nth(3)).toHaveText("Rp100.000");
    // Dasar target = omzet lunas: akumulasi memakai omzet (Rp150.000), bukan gross profit.
    await expect(pnl.getByRole("columnheader", { name: "Akumulasi omzet lunas vs target" })).toHaveCount(1);
    await expect(hariIni.getByRole("cell").nth(4)).toContainText("Rp150.000");
    await expect(hariIni.getByRole("cell").nth(4)).toContainText("Kurang Rp24.850.000");
    await expect(page.locator("main")).not.toContainText("Order per hari");
    await buka("/iklan", lebar);
    await expect(page.locator("main")).toContainText("Iklan Uji Live");
    await expect(page.locator("main")).not.toContainText(/Contoh memakai|sintetis|1–15 Des/);
    await expect(page.locator("main")).toContainText(/Belanja Meta\s+Rp50\.000/, { useInnerText: true });
    // Order ber-UTM dan ber-cookie klik teratribusi ke iklannya (ROAS internal 150.000 ÷ 50.000).
    await expect(page.locator("main")).toContainText(/Order teratribusi\s+1\s+0 tanpa atribusi iklan/, { useInnerText: true });
    await expect(page.locator("main")).toContainText(/ROAS internal\s+3,00/, { useInnerText: true });
  }
  // URL iklan asli pemilik (utm_content = nama iklan, tanpa _fbc): order teratribusi naik dan berlencana "cocok nama".
  execFileSync("npx", ["tsx", "tests/e2e-live-kosong/isi.ts", "nama"], { env: { ...process.env, ...envDb }, stdio: "pipe" });
  await buka("/iklan", "ponsel");
  await expect(page.locator("main")).toContainText(/Order teratribusi\s+2\s+0 tanpa atribusi iklan/, { useInnerText: true });
  await expect(page.locator("main")).toContainText(/ROAS internal\s+6,00/, { useInnerText: true });
  await expect(page.locator("main")).toContainText("1 cocok nama");
  await expect(page.locator("main")).toContainText("1 di antaranya cocok nama");
  // Gambar CDN lolos CSP dan benar-benar dimuat.
  await buka("/produk", "ponsel");
  const gambar = page.locator('main img[src^="https://cdn.scalev.id/"]').first();
  await expect(gambar).toHaveAttribute("alt", /.+/);
  await expect.poll(() => gambar.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0);
  di = "";

  expect(logWorker, "worker tidak berjalan").toContain("berjalan");
  const logWeb = readFileSync(join(dir, "web.log"), "utf8");
  for (const [nama, log] of [["web", logWeb], ["worker", logWorker]] as const) {
    const baris = log.split("\n").filter((l) => /⨯|Error|error:|gagal|permission denied|\bERROR\b/i.test(l));
    if (baris.length) galat.push(`log ${nama}:\n${[...new Set(baris)].slice(0, 30).join("\n")}`);
  }
  expect([...new Set(galat)].join("\n")).toBe("");

  // CDN gagal: kembali ke sampul warna (sesudah pemeriksaan galat, karena peramban mencatat muat gagal di console).
  await page.unroute(CDN);
  await page.route(CDN, (r) => r.abort());
  await page.goto("/produk");
  await expect(page.locator('main i[aria-hidden="true"]').first()).toBeVisible();
  await expect(page.locator('main img[src^="https://cdn.scalev.id/"]')).toHaveCount(0);
});
