// Sandi sementara (APP_MODE=test): CLI tanpa TTY → masuk → wajib ganti sandi → daftar MFA → masuk lagi.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { expect, test, type APIRequestContext } from "@playwright/test";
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
  // Sebelum authenticator terdaftar, dashboard dan API tetap tertutup (R-48).
  await page.goto("/keuangan");
  await expect(page).toHaveURL(/\/masuk\/mfa$/);
  expect((await (await page.request.get("/api/v1/finance")).json()).error.code).toBe("MFA_ENROLL_REQUIRED");
  await expect(page.getByRole("button", { name: "Keluar" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Kembali ke dashboard" })).toHaveCount(0);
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

// R-51: submit sebelum JavaScript siap tidak boleh menaruh sandi di URL (log proksi, riwayat browser).
test("tanpa JavaScript, sandi tidak pernah masuk URL", async ({ browser }) => {
  const ctx = await browser.newContext({ javaScriptEnabled: false });
  const page = await ctx.newPage();
  const url: string[] = [];
  page.on("request", (r) => url.push(r.url()));
  await page.goto("/masuk");
  await page.getByLabel("Login").fill("siapa@ngajigaes.test");
  await page.getByLabel("Sandi", { exact: true }).fill("rahasia-jangan-di-url");
  await page.getByRole("button", { name: "Masuk" }).click();
  await page.waitForLoadState("load");
  expect(url.length).toBeGreaterThan(1);
  expect(url.concat(page.url()).join("\n")).not.toContain("rahasia-jangan-di-url");
  await ctx.close();
});

// Halaman (app) diminta langsung sebagai payload RSC: layout bisa dilewati klien, jadi halaman sendiri tidak boleh
// memberi izin apa pun kepada sesi yang dibatasi.
test("payload RSC halaman aplikasi tanpa izin apa pun untuk sesi sandi sementara dan sesi tanpa MFA", async ({ playwright, baseURL }) => {
  const halaman = readdirSync("src/app/(app)", { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith("page.tsx") && !f.startsWith("dev/"))
    .map((f) => "/" + f.replace(/\/?page\.tsx$/, "").replace("[id]", "1"));
  expect(halaman.length).toBeGreaterThan(20);
  const izinBocor = /"can[A-Za-z]*":true/;
  // Pohon router yang mengaku layout (app) sudah dimuat (isi di bawahnya belum): server melewati layout dan
  // penjaga redirect-nya, lalu merender halaman saja.
  const rsc = () => ({ RSC: "1", "Next-Router-State-Tree": encodeURIComponent(JSON.stringify(["", { children: ["(app)", {}] }])) });
  const sapu = async (request: APIRequestContext, headers: (p: string) => Record<string, string>) => {
    const bocor: string[] = [];
    for (const p of halaman) {
      let r = await request.get(p, { headers: headers(p), maxRedirects: 0 });
      // Next mengalihkan dulu ke ?_rsc=<hash header>; pengalihan ke halaman lain (masuk) tidak diikuti.
      const lanjut = r.headers()["location"];
      if (lanjut?.includes("_rsc")) r = await request.get(lanjut, { headers: headers(p), maxRedirects: 0 });
      if (izinBocor.test(await r.text())) bocor.push(p);
    }
    return bocor;
  };
  const sesi = async () => {
    const c = await playwright.request.newContext({ baseURL });
    const sandi = execFileSync("npx", ["tsx", "scripts/aktivasi/cli.ts", "atur-sandi", "--login", LOGIN, "--sementara", "--reset-mfa"], {
      env: { ...process.env, APP_MODE: "test", DATABASE_URL: dbUrl },
      encoding: "utf8",
    }).match(/[a-z2-9]{5}(?:-[a-z2-9]{5}){3}/)![0];
    expect((await c.post("/api/v1/session", { data: { login: LOGIN, password: sandi } })).ok()).toBeTruthy();
    return c;
  };

  const terbatas = await sesi();
  const polos = () => ({ RSC: "1" });
  expect(await sapu(terbatas, polos)).toEqual([]);
  expect(await sapu(terbatas, rsc)).toEqual([]);

  await pool.query("update users set password_must_change = false, temp_password_expires_at = null, temp_password_used_at = null where login = $1", [LOGIN]);
  expect(await sapu(terbatas, polos)).toEqual([]);
  expect(await sapu(terbatas, rsc)).toEqual([]);

  // Kontrol positif: sesi yang sama sesudah lolos MFA memang membawa izin, jadi sapuan di atas bermakna.
  await pool.query("update auth_sessions set mfa_verified_at = now() where revoked_at is null and user_id in (select id from users where login = $1)", [LOGIN]);
  expect((await sapu(terbatas, rsc)).length).toBeGreaterThan(3);
  expect((await sapu(terbatas, polos)).length).toBeGreaterThan(3);
  await terbatas.dispose();
});
