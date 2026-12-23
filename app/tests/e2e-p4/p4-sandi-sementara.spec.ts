// Sandi sementara (APP_MODE=test): CLI tanpa TTY → masuk → wajib ganti sandi → daftar MFA → masuk lagi.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { base32Decode, totp } from "../../src/server/auth-mfa";

const dbUrl = process.env.DATABASE_URL ?? readFileSync(".pgdata/database-url", "utf8").trim();
const pool = new Pool({ connectionString: dbUrl, max: 2 });
const LOGIN = "sandi.e2e@ngajigaes.test";
const BARU = "kopi-tubruk-pagi-e2e-77";

test.beforeAll(async () => {
  const { rows } = await pool.query<{ id: string }>(
    `insert into users (login, display_name, initials, roles, mfa_required) values ($1, 'Uji Sandi', 'US', '{owner}', true)
     on conflict (login) do update set active = true returning id`,
    [LOGIN],
  );
  await pool.query("delete from user_mfa where user_id = $1", [rows[0]!.id]);
  await pool.query(
    "insert into access_grants (user_id, store_id, scope, roles) select $1, id, 'store', '{owner}' from stores where code = 'store-demo' on conflict do nothing",
    [rows[0]!.id],
  );
});
test.afterAll(async () => {
  await pool.query("update users set active = false where login = $1", [LOGIN]);
  await pool.end();
});

test("masuk dengan sandi sementara, ganti sandi, daftar MFA", async ({ page }) => {
  const out = execFileSync("npx", ["tsx", "scripts/aktivasi/cli.ts", "atur-sandi", "--login", LOGIN, "--sementara"], {
    env: { ...process.env, APP_MODE: "test", DATABASE_URL: dbUrl },
    encoding: "utf8",
  });
  const sementara = out.match(/[a-z2-9]{5}(?:-[a-z2-9]{5}){3}/)![0];

  const masuk = async (sandi: string) => {
    await page.goto("/masuk");
    await page.getByLabel("Login").fill(LOGIN);
    await page.getByLabel("Sandi", { exact: true }).fill(sandi);
    await page.getByRole("button", { name: "Masuk" }).click();
  };
  await masuk(sementara);
  await expect(page).toHaveURL(/\/masuk\/sandi$/);
  await expect(page.getByRole("heading", { level: 1, name: "Ganti sandi" })).toBeVisible();

  // Halaman lain dan API tetap tertutup.
  await page.goto("/ringkasan");
  await expect(page).toHaveURL(/\/masuk\/sandi$/);
  const api = await page.request.get("/api/v1/overview");
  expect(api.status()).toBe(403);
  expect((await api.json()).error.code).toBe("PASSWORD_CHANGE_REQUIRED");

  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.setViewportSize({ width: 1280, height: 800 });

  await page.getByLabel("Sandi sementara").fill(sementara);
  await page.getByLabel("Sandi baru", { exact: true }).fill(BARU);
  await page.getByLabel("Ulangi sandi baru").fill(BARU + "x");
  await page.getByRole("button", { name: "Simpan sandi baru" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "tidak sama" })).toBeVisible();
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

  // Pengaturan > Akun membawa ke ganti sandi biasa, yang kini meminta kode.
  await page.goto("/pengaturan");
  await page.getByRole("link", { name: /Ganti sandi.*Ganti/ }).click();
  await expect(page).toHaveURL(/\/masuk\/sandi$/);
  await expect(page.getByLabel("Sandi lama")).toBeVisible();
  await expect(page.getByLabel("Kode verifikasi")).toBeVisible();

  // Sandi sementara mati; sandi baru + kode berikutnya diterima.
  await page.context().clearCookies();
  await masuk(sementara);
  await expect(page.getByRole("alert").filter({ hasText: "Login atau sandi salah." })).toBeVisible();
  await masuk(BARU);
  await page.getByLabel("Kode verifikasi").fill(totp(secret, Date.now() + 30_000));
  await page.getByRole("button", { name: "Masuk" }).click();
  await expect(page).toHaveURL(/\/ringkasan$/);
});
