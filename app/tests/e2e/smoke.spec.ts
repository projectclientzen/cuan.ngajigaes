import { expect, test } from "@playwright/test";

test("GET /api/v1/me tanpa cookie → 401", async ({ request }) => {
  const res = await request.get("/api/v1/me");
  expect(res.status()).toBe(401);
  expect(res.headers()["cache-control"]).toContain("no-store");
  expect((await res.json()).error.code).toBe("UNAUTHENTICATED");
});

test("POST /api/v1/session menolak peran tidak valid", async ({ request }) => {
  const res = await request.post("/api/v1/session", { data: { role: "root" } });
  expect(res.status()).toBe(422);
});

test("masuk, lihat shell, keluar", async ({ page }) => {
  await page.goto("/ringkasan");
  await expect(page).toHaveURL(/\/masuk\?next=%2Fringkasan$/);
  await expect(page.getByRole("heading", { name: "Masuk ke NgajiGaes" })).toBeVisible();

  await page.getByRole("button", { name: "Masuk ke simulasi" }).click();
  await expect(page).toHaveURL(/\/ringkasan$/);
  const nav = page.getByRole("complementary", { name: "Navigasi utama" });
  await expect(nav.getByRole("link", { name: "Ringkasan" })).toHaveAttribute("aria-current", "page");
  await expect(nav.getByRole("link", { name: /Pipeline CRM/ })).toContainText("4");
  await expect(page.getByText("Data simulasi")).toBeVisible();

  await page.getByRole("button", { name: /Mas Zen/ }).click();
  await page.getByRole("button", { name: "Keluar" }).click();
  await expect(page).toHaveURL(/\/masuk/);
  await page.goto("/ringkasan");
  await expect(page).toHaveURL(/\/masuk/);
});

test("next eksternal diabaikan setelah masuk", async ({ page }) => {
  await page.goto("/masuk?next=//evil.com");
  await page.getByRole("button", { name: "Masuk ke simulasi" }).click();
  await expect(page).toHaveURL(/localhost:3100\/ringkasan$/);
});

test("peran CS masuk dan sesi memuat izin sesuai peran", async ({ page }) => {
  await page.goto("/masuk");
  await page.getByRole("button", { name: "CS" }).click();
  await expect(page).toHaveURL(/\/ringkasan$/);
  const me = await page.evaluate(() => fetch("/api/v1/me").then((r) => r.json()));
  expect(me.role).toBe("cs");
  expect(me.permissions).not.toContain("finance.read");
});
