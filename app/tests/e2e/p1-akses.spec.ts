import { expect, test } from "@playwright/test";
import { loginAs } from "./helpers";

test.describe("Hak akses", () => {
  test("Pengamat: /data dibatasi dan API order 403", async ({ page }) => {
    await loginAs(page, "Pengamat");
    await page.goto("/data");
    await expect(page.getByText(/Akses dibatasi/).first()).toBeVisible();
    await expect(page.getByRole("row")).toHaveCount(0);
    const res = await page.request.get("/api/v1/orders");
    expect(res.status()).toBe(403);
  });

  test("tanpa cookie API order 401", async ({ playwright, baseURL }) => {
    const ctx = await playwright.request.newContext({ baseURL });
    const res = await ctx.get("/api/v1/orders");
    expect(res.status()).toBe(401);
    await ctx.dispose();
  });

  test("Marketing: nama pelanggan di detail order tersamar", async ({ page }) => {
    await loginAs(page, "Marketing");
    await page.goto("/data/NG15790");
    await expect(page.getByRole("heading", { level: 1 })).toContainText("NG15790");
    await expect(page.getByText(/\w+\*+/).first()).toBeVisible();
  });

  test("Pemilik melihat nama pelanggan tanpa penyamaran di API", async ({ page }) => {
    await loginAs(page, "Pemilik");
    const res = await page.request.get("/api/v1/orders/NG15790");
    expect(res.status()).toBe(200);
    expect(JSON.stringify(await res.json())).not.toMatch(/"customer[^"]*":\s*"[^"]*\*/);
  });
});
