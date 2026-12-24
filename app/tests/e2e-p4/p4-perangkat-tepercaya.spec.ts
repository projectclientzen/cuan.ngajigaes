// Perangkat tepercaya (APP_MODE=test): kode + centang → keluar → masuk tanpa kode → cabut → kode diminta lagi.
import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { confirmEnrollment, startEnrollment, totp, base32Decode } from "../../src/server/auth-mfa";
import { hashPassword } from "../../src/server/db/password";
import { loadEnv } from "../../src/server/env";

const dbUrl = process.env.DATABASE_URL ?? readFileSync(".pgdata/database-url", "utf8").trim();
const pool = new Pool({ connectionString: dbUrl, max: 2 });
const LOGIN = "perangkat.e2e@ngajigaes.test";
const SANDI = "kopi-perangkat-tepercaya-e2e";
// Sama dengan SESSION_SECRET di playwright.p4.config.ts: mode test menurunkan kunci MFA darinya.
const { mfaKey } = loadEnv({ APP_MODE: "test", SESSION_SECRET: "e2e-p4-only-secret-not-for-use-0123456789abcdef", DATABASE_URL: dbUrl });
let secret: Buffer;

test.beforeAll(async () => {
  const { rows } = await pool.query<{ id: string }>(
    `insert into users (login, display_name, initials, roles, mfa_required, password_hash) values ($1, 'Uji Perangkat', 'UP', '{owner}', true, $2)
     on conflict (login) do update set active = true, password_hash = excluded.password_hash returning id`,
    [LOGIN, await hashPassword(SANDI)],
  );
  const id = rows[0]!.id;
  await pool.query("delete from user_mfa where user_id = $1", [id]);
  await pool.query("delete from auth_attempts where bucket like 'mfa:' || $1 || '%'", [id]);
  await pool.query(
    "insert into access_grants (user_id, store_id, scope, roles) select $1, id, 'store', '{owner}' from stores where code = 'store-demo' on conflict do nothing",
    [id],
  );
  const e = await startEnrollment(pool, mfaKey, { id, login: LOGIN });
  secret = base32Decode(e.secret);
  // Konfirmasi dengan waktu 90 detik lalu supaya kode sekarang dan berikutnya belum terpakai.
  const lalu = Date.now() - 90_000;
  expect(await confirmEnrollment(pool, mfaKey, id, totp(secret, lalu), lalu)).not.toBeNull();
});
test.afterAll(async () => {
  await pool.query("update users set active = false where login = $1", [LOGIN]);
  await pool.end();
});

test("ingat perangkat, masuk tanpa kode, cabut, dan tanpa centang kode diminta lagi", async ({ page }) => {
  const sandi = async () => {
    await page.goto("/masuk");
    await page.getByLabel("Login").fill(LOGIN);
    await page.getByLabel("Sandi", { exact: true }).fill(SANDI);
    await page.getByRole("button", { name: "Masuk" }).click();
  };
  const keluar = async () => {
    expect((await page.request.delete("/api/v1/session", { headers: { "content-type": "application/json" } })).ok()).toBeTruthy();
  };
  const ingat = page.getByRole("checkbox", { name: "Ingat perangkat ini selama 30 hari" });

  await sandi();
  await expect(ingat).toBeChecked();
  await page.getByLabel("Kode verifikasi").fill(totp(secret, Date.now()));
  await page.getByRole("button", { name: "Masuk" }).click();
  await expect(page).toHaveURL(/\/ringkasan$/);
  const cookie = (await page.context().cookies()).find((c) => c.name === "__Host-ng_device")!;
  expect(cookie).toMatchObject({ httpOnly: true, secure: true, sameSite: "Lax", path: "/" });

  await keluar();
  await sandi();
  await expect(page).toHaveURL(/\/ringkasan$/);
  // Aksi sensitif tetap meminta kode.
  const sensitif = await page.request.put("/api/v1/alerts/config", { data: {} });
  expect(sensitif.status()).toBe(403);
  expect((await sensitif.json()).error.code).toBe("MFA_REQUIRED");

  await page.goto("/masuk/mfa");
  await expect(page.getByRole("heading", { name: "Perangkat tepercaya" })).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: "(perangkat ini)" })).toContainText("Terakhir dipakai");
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  if (process.env.NG_SHOT) await page.screenshot({ path: process.env.NG_SHOT, fullPage: true });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByRole("button", { name: "Cabut semua" }).click();
  await expect(page.getByText("Tidak ada. Centang")).toBeVisible();

  await keluar();
  await sandi();
  await ingat.uncheck();
  await page.getByLabel("Kode verifikasi").fill(totp(secret, Date.now() + 30_000));
  await page.getByRole("button", { name: "Masuk" }).click();
  await expect(page).toHaveURL(/\/ringkasan$/);

  await keluar();
  await sandi();
  await expect(page.getByLabel("Kode verifikasi")).toBeVisible();
  await expect(page).toHaveURL(/\/masuk$/);
});
