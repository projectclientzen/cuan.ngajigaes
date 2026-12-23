// Pengaturan > Integrasi (APP_MODE=test): pemilik menyimpan koneksi Scalev dan akun iklan, lalu meminta tarik ulang.
// Tanpa worker dan tanpa jaringan: tarik ulang berhenti di antrean. Keadaan seed dikembalikan setelahnya.
import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { Pool } from "pg";

const creds = JSON.parse(readFileSync(".pgdata/seed-credentials.json", "utf8")) as Record<string, string>;
const dbUrl = process.env.DATABASE_URL ?? readFileSync(".pgdata/database-url", "utf8").trim();
const pool = new Pool({ connectionString: dbUrl, max: 2 });
const OWNER = "owner@ngajigaes.test";
const ACCOUNT = "act_5550009998887";

test.afterAll(async () => {
  await pool.query("delete from jobs where kind = 'orders.sync'");
  await pool.query("update connections set webhook_secret_ref = null, capabilities = capabilities - 'store_id', enabled = true where provider = 'scalev' and mode = 'simulation'");
  await pool.query("delete from ad_store_links where account_id in (select id from ad_accounts where account_ext = $1)", [ACCOUNT.slice(4)]);
  await pool.query("delete from ad_accounts where account_ext = $1", [ACCOUNT.slice(4)]);
  await pool.end();
});

test("pemilik menyimpan koneksi Scalev, akun iklan, dan meminta tarik ulang (desktop dan ponsel)", async ({ page }) => {
  const r = await page.request.post("/api/v1/session", { data: { login: OWNER, password: creds[OWNER] } });
  expect(r.ok()).toBeTruthy();
  await pool.query("update auth_sessions set mfa_verified_at = now() where user_id = (select id from users where login = $1) and revoked_at is null", [OWNER]);
  await page.goto("/pengaturan");

  const scalev = page.getByRole("region", { name: "Koneksi Scalev" });
  await scalev.getByLabel("ID toko Scalev").fill("12345");
  await scalev.getByLabel("Nama referensi rahasia webhook").fill("whsec_nilai_asli");
  await scalev.getByRole("button", { name: "Simpan koneksi Scalev" }).click();
  await expect(scalev.getByRole("alert")).toContainText("bukan nilai rahasianya");
  await scalev.getByLabel("Nama referensi rahasia webhook").fill("env:SCALEV_WEBHOOK_SIGNING_SECRET");
  await scalev.getByRole("button", { name: "Simpan koneksi Scalev" }).click();
  await expect(scalev.getByText("env:SCALEV_WEBHOOK_SIGNING_SECRET", { exact: true })).toBeVisible();
  await expect(scalev.getByText("Tidak ada").first()).toBeVisible();

  const meta = page.getByRole("region", { name: "Akun iklan Meta" });
  await meta.getByLabel("Tambah ID akun iklan").fill(ACCOUNT);
  await meta.getByRole("button", { name: "Simpan akun iklan" }).click();
  await expect(meta.getByText(`(${ACCOUNT})`)).toBeVisible();
  await meta.getByRole("button", { name: `Matikan ${ACCOUNT}` }).click();
  await expect(meta.getByRole("button", { name: `Aktifkan ${ACCOUNT}` })).toBeVisible();

  const tarik = page.getByRole("region", { name: "Tarik ulang order Scalev" });
  await tarik.getByRole("button", { name: "Tarik ulang", exact: true }).click();
  await expect(tarik.getByText("Tarik order sedang antre atau berjalan.")).toBeVisible();

  for (const [width, height] of [[1440, 1000], [390, 844]] as const) {
    await page.setViewportSize({ width, height });
    await page.reload();
    await expect(tarik).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/integrasi-${width}.png`, fullPage: true });
  }
});
