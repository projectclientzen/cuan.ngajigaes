// Sambungan P3 produk/keuangan <-> Meta P4 di PostgreSQL (APP_MODE=test): UI impor CSV di /iklan (ajukan oleh marketing,
// setujui oleh pemilik) dan layar produk/eksperimen yang memakai HPP berversi, pagu rencana bulanan dan belanja P4.
// Bukti layar di bukti/P3P4 (1440 dan 390).
import { readFileSync } from "node:fs";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { Pool } from "pg";

const creds = JSON.parse(readFileSync(".pgdata/seed-credentials.json", "utf8")) as Record<string, string>;
const dbUrl = process.env.DATABASE_URL ?? readFileSync(".pgdata/database-url", "utf8").trim();
const pool = new Pool({ connectionString: dbUrl, max: 2 });
const SHOT = "../bukti/P3P4";
const OWNER = "owner@ngajigaes.test";
const MARKETING = "marketing@ngajigaes.test";

test.describe.configure({ mode: "default" });
test.afterAll(async () => {
  await cleanupCsv();
  await pool.end();
});

/** Kembalikan keadaan seed: impor CSV uji dilepas dan baris insight kembali bersumber API. Nilai tidak pernah diubah (CSV memakai nilai yang sama). */
async function cleanupCsv() {
  await pool.query("update ad_insights set source_kind = 'meta_api' where source_kind = 'csv_recovery'");
  await pool.query("delete from ad_sources where source_kind = 'csv_recovery' and reason like 'E2E sambung%'").catch(async () => {
    await pool.query("update ad_sources set status = 'superseded', superseded_at = now() where source_kind = 'csv_recovery' and reason like 'E2E sambung%' and status = 'active'");
  });
}

async function login(request: APIRequestContext, who: string) {
  const r = await request.post("/api/v1/session", { data: { login: who, password: creds[who] } });
  expect(r.ok()).toBeTruthy();
  // Sesi pemilik harus lolos authenticator (R-48); ditandai lolos tetapi tidak segar.
  await pool.query("update auth_sessions set mfa_verified_at = now() - interval '1 day' where mfa_verified_at is null and revoked_at is null and user_id in (select id from users where login = $1)", [who]);
}
const freshMfa = (who: string) =>
  pool.query("update auth_sessions set mfa_verified_at = now() where user_id = (select id from users where login = $1) and revoked_at is null", [who]);

async function shots(page: Page, name: string, path: string) {
  for (const [w, h, tag] of [[1440, 1000, "1440"], [390, 900, "390"]] as const) {
    await page.setViewportSize({ width: w, height: h });
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    await page.screenshot({ path: `${SHOT}/${name}-${tag}.png`, fullPage: true });
  }
}

test("impor CSV di /iklan: marketing mengajukan, pemilik menyetujui, angka belanja tidak berlipat", async ({ page }) => {
  // CSV memakai nilai yang sama dengan insight yang ada, sehingga total belanja tidak boleh berubah.
  const row = await pool.query<{ ad_ext: string; d: string; spend: string; impressions: string; link_clicks: string }>(
    `select a.ad_ext, to_char(i.report_date, 'YYYY-MM-DD') as d, i.spend::text, i.impressions::text, i.link_clicks::text
       from ad_insights i join ads a on a.id = i.ad_id where i.report_date = '2026-12-10' order by length(a.ad_ext), a.ad_ext limit 1`,
  );
  const r = row.rows[0]!;
  const csv = `Ad ID,Day,Amount spent (IDR),Impressions,Link clicks\n${r.ad_ext},${r.d},${r.spend},${r.impressions},${r.link_clicks}\n`;
  const total = async () => Number((await pool.query<{ s: string }>("select sum(spend)::text as s from ad_insights where report_date between '2026-12-01' and '2026-12-15'")).rows[0]!.s);
  const before = await total();
  expect(before).toBe(12_729_000);

  await login(page.request, MARKETING);
  await page.goto("/iklan");
  const panel = page.getByRole("region", { name: "Impor CSV cadangan" });
  await expect(panel).toBeVisible();
  await expect(panel).toContainText("Belum ada impor CSV");
  await expect(panel.getByRole("button", { name: "Setujui" })).toHaveCount(0);

  await panel.getByRole("button", { name: "Impor CSV" }).click();
  const dlg = page.getByRole("dialog");
  // validasi sisi klien: tanpa berkas dan tanpa alasan
  await dlg.getByRole("button", { name: "Ajukan untuk disetujui" }).click();
  await expect(dlg.getByText("Pilih berkas CSV.")).toBeVisible();
  await dlg.locator('input[type="file"]').setInputFiles({ name: "export-ads-manager.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await dlg.getByPlaceholder(/API Meta gagal/).fill("E2E sambung: API Meta gagal sejak 14 Des");
  await page.screenshot({ path: `${SHOT}/iklan-impor-dialog-1440.png` });
  await dlg.getByRole("button", { name: "Ajukan untuk disetujui" }).click();
  await expect(dlg.getByText(/menunggu persetujuan pemilik/)).toBeVisible();
  await expect(dlg.getByText(/Angka laporan belum berubah/)).toBeVisible();
  await dlg.getByRole("button", { name: "Selesai" }).click();
  await expect(panel.getByText("Menunggu persetujuan")).toBeVisible();
  await expect(panel.getByRole("button", { name: "Setujui" })).toHaveCount(0); // marketing tidak punya hak menyetujui
  expect(await total()).toBe(before);

  // berkas tidak valid ditolak server dengan pesan yang bisa dibaca
  await panel.getByRole("button", { name: "Impor CSV" }).click();
  await dlg.locator('input[type="file"]').setInputFiles({ name: "salah.csv", mimeType: "text/csv", buffer: Buffer.from("Nama,Biaya\nIklan A,1000\n") });
  await dlg.getByPlaceholder(/API Meta gagal/).fill("E2E sambung: uji berkas salah");
  await dlg.getByRole("button", { name: "Ajukan untuk disetujui" }).click();
  await expect(dlg.getByText(/Kolom ID iklan wajib ada/)).toBeVisible();
  await page.keyboard.press("Escape");

  // pemilik menyetujui (MFA segar diminta server untuk aksi sensitif)
  await login(page.request, OWNER);
  await page.goto("/iklan");
  const p2 = page.getByRole("region", { name: "Impor CSV cadangan" });
  await expect(p2.getByText("Menunggu persetujuan")).toBeVisible();
  await p2.getByRole("button", { name: "Setujui" }).click();
  await expect(page.getByText(/Aksi ini butuh verifikasi dua langkah/)).toBeVisible();
  await page.screenshot({ path: `${SHOT}/iklan-impor-mfa-1440.png`, fullPage: true });
  await freshMfa(OWNER);
  await p2.getByRole("button", { name: "Setujui" }).click();
  await expect(p2.getByText("Aktif", { exact: true })).toBeVisible();
  await expect(p2).toContainText("Disetujui Mas Zen");
  expect(await total()).toBe(before); // nilai sama, tidak dijumlahkan dua kali
  await expect(page.getByRole("region", { name: "Status sinkron Meta" })).toContainText("CSV aktif");
  await shots(page, "iklan-impor", "/iklan");
});

test("layar produk dan eksperimen dari PostgreSQL: HPP berversi, pagu rencana, belanja Meta (bukti)", async ({ page }) => {
  await login(page.request, OWNER);
  const api = async (p: string) => (await page.request.get(p)).json();
  const list = await api("/api/v1/products");
  const sum = list.rows.reduce((a: number, r: { paid_revenue: string }) => a + Number(r.paid_revenue), 0);
  expect(sum + Number(list.unmapped.paid_revenue)).toBe(52_007_000);
  expect(list.rows.every((r: { unit_cost: { value: string } }) => r.unit_cost.value === "12000")).toBe(true);
  const spend = list.rows.reduce((a: number, r: { spend: { value: string } }) => a + Number(r.spend.value), 0);
  expect(spend).toBe(12_729_000);
  const ex = await api("/api/v1/experiments");
  expect(ex.funds).toMatchObject({ budget: "24000000", source: "spend_limit" });

  await page.goto("/produk/product-2");
  const panel = page.getByRole("region", { name: "Riwayat biaya (HPP)" });
  await expect(panel).toContainText("Berlaku sekarang");
  await expect(panel).toContainText("Berlaku 2026-11-01");
  await shots(page, "produk", "/produk");
  await shots(page, "produk-detail", "/produk/product-2");
  await shots(page, "eksperimen", "/eksperimen/EXP-001");
});
