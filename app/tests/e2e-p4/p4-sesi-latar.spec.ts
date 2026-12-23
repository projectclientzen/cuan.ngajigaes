// R-45: tab yang ditinggal terbuka tidak memperpanjang sesi, walau event live memuat ulang data, pita alarm dan kerangka halaman.
import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { Pool } from "pg";

const creds = JSON.parse(readFileSync(".pgdata/seed-credentials.json", "utf8")) as Record<string, string>;
const dbUrl = process.env.DATABASE_URL ?? readFileSync(".pgdata/database-url", "utf8").trim();
const pool = new Pool({ connectionString: dbUrl, max: 2 });
const OWNER = "owner@ngajigaes.test";

test.afterAll(async () => {
  await pool.end();
});

test("event live tidak memperpanjang sesi; tindakan pengguna tetap memperpanjang", async ({ page }) => {
  const r = await page.request.post("/api/v1/session", { data: { login: OWNER, password: creds[OWNER] } });
  expect(r.ok()).toBeTruthy();
  await pool.query("update auth_sessions set mfa_verified_at = now() where user_id = (select id from users where login = $1) and revoked_at is null", [OWNER]);
  const hello = page.waitForResponse((x) => x.url().includes("/api/v1/events"));
  await page.goto("/ringkasan");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await hello;
  await page.waitForLoadState("load");
  await page.waitForTimeout(1500);

  const sesi = "user_id = (select id from users where login = $1) and revoked_at is null";
  const lama = new Date(Date.now() - 30 * 60_000);
  await pool.query(`update auth_sessions set last_seen_at = $2 where ${sesi}`, [OWNER, lama]);
  const terakhir = async () => (await pool.query<{ t: Date }>(`select max(last_seen_at) as t from auth_sessions where ${sesi}`, [OWNER])).rows[0]!.t;

  const dimuatUlang = Promise.all([
    page.waitForResponse((x) => x.url().includes("/api/v1/overview")),
    page.waitForResponse((x) => x.url().includes("/api/v1/alerts")),
    page.waitForResponse((x) => x.url().includes("_rsc=")), // kerangka halaman (router.refresh)
  ]);
  await pool.query("select ng_append_outbox(id, null, 'source', 'meta') from stores where code = 'store-demo'");
  for (const x of await dimuatUlang) expect(x.status(), x.url()).toBe(200);
  await page.waitForTimeout(1000);
  expect(await terakhir()).toEqual(lama);

  await page.goto("/data");
  await expect.poll(async () => (await terakhir()).getTime()).toBeGreaterThan(lama.getTime());
});
