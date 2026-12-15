import { expect, test } from "@playwright/test";
import { loginAs, URL_OMZET } from "./helpers";

test.describe("F02 Penjelajah data dan detail order", () => {
  test.beforeEach(async ({ page }) => {
    await loginAs(page, "Pemilik");
  });

  test("KPI Omzet lunas membuka daftar 523 order terfilter", async ({ page }) => {
    await page.getByRole("link", { name: /Omzet lunas/ }).click();
    await expect(page).toHaveURL(/\/data\?/);
    expect(new URL(page.url()).searchParams.get("status")).toBe("paid");
    expect(new URL(page.url()).searchParams.get("from")).toBe("2026-12-01");
    expect(new URL(page.url()).searchParams.get("to")).toBe("2026-12-15");
    await expect(page.getByRole("heading", { level: 1, name: "Penjelajah data" })).toBeVisible();
    await expect(page.getByText("523").first()).toBeVisible();
    await expect(page.getByText("1–10 dari 523")).toBeVisible();
    await expect(page.getByRole("tab", { name: /Lunas/ })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("tab", { name: /Semua/ })).toBeVisible();
    await expect(page.getByRole("tab", { name: /Menunggu/ })).toBeVisible();
    expect(await page.getByRole("row").count()).toBeGreaterThan(5);
  });

  test("paginasi Berikutnya/Sebelumnya", async ({ page }) => {
    await page.goto(URL_OMZET);
    await expect(page.getByText("1–10 dari 523")).toBeVisible();
    await page.getByRole("button", { name: "Berikutnya" }).or(page.getByRole("link", { name: "Berikutnya" })).first().click();
    await expect(page.getByText("11–20 dari 523")).toBeVisible();
    await page.getByRole("button", { name: "Sebelumnya" }).or(page.getByRole("link", { name: "Sebelumnya" })).first().click();
    await expect(page.getByText("1–10 dari 523")).toBeVisible();
  });

  test("pencarian memfilter tanpa menaruh kata kunci di URL", async ({ page }) => {
    await page.goto(URL_OMZET);
    const kata = "Tanya Jawab";
    await page.getByLabel("Cari order, pelanggan, produk").fill(kata);
    await page.getByLabel("Cari order, pelanggan, produk").press("Enter");
    await expect(page.getByText("1–10 dari 523")).toHaveCount(0);
    expect(decodeURIComponent(page.url()).toLowerCase()).not.toContain(kata.toLowerCase());
    expect(page.url()).not.toMatch(/[?&](q|search|cari)=/);
  });

  test("detail order lalu Kembali mempertahankan filter, tab dan halaman", async ({ page }) => {
    await page.goto(URL_OMZET);
    await page.getByRole("button", { name: "Berikutnya" }).or(page.getByRole("link", { name: "Berikutnya" })).first().click();
    await expect(page.getByText("11–20 dari 523")).toBeVisible();
    const urlDaftar = page.url();
    await page.getByRole("row").nth(1).click();
    await expect(page).toHaveURL(/\/data\/[A-Za-z0-9_-]+$/);
    const id = page.url().split("/").pop() as string;
    await expect(page.getByRole("heading", { level: 1 })).toContainText(id);
    await expect(page.getByText(/Lunas/).first()).toBeVisible();
    await expect(page.getByText(/Rp\d/).first()).toBeVisible();
    await expect(page.getByText(/Pelanggan/).first()).toBeVisible();
    await expect(page.getByText(/Tanpa atribusi|AD-\d+|Iklan/).first()).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(urlDaftar);
    await expect(page.getByText("11–20 dari 523")).toBeVisible();
    await expect(page.getByRole("tab", { name: /Lunas/ })).toHaveAttribute("aria-selected", "true");
  });

  test("detail langsung /data/NG15790 dapat dibuka", async ({ page }) => {
    await page.goto("/data/NG15790");
    await expect(page.getByRole("heading", { level: 1 })).toContainText("NG15790");
  });

  test("ekspor CSV memuat 523 baris data dengan ID unik", async ({ page }) => {
    await page.goto(URL_OMZET);
    const [unduhan] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "Ekspor" }).click(),
    ]);
    expect(unduhan.suggestedFilename()).toMatch(/\.csv$/);
    const path = await unduhan.path();
    const fs = await import("node:fs/promises");
    const teks = (await fs.readFile(path, "utf8")).replace(/^﻿/, "");
    const baris = teks.split(/\r?\n/).filter((b) => b.trim() !== "" && !b.startsWith("#"));
    const idx = baris.findIndex((b) => /(^|[,;])"?(ID|ID order|order_id)"?([,;]|$)/i.test(b));
    expect(idx).toBeGreaterThanOrEqual(0);
    const data = baris.slice(idx + 1);
    expect(data).toHaveLength(523);
    const ids = new Set(data.map((b) => (b.split(/[,;]/)[0] ?? "").replace(/"/g, "")));
    expect(ids.size).toBe(523);
  });
});
