// PWA dan pita alarm (ralat B5.1). Demo: skenario "Meta tertunda" memunculkan satu alarm kritis.
import { expect, test } from "@playwright/test";
import { loginAs, restoreDemo } from "./helpers";

test.afterEach(async ({ page }) => {
  await loginAs(page);
  await restoreDemo(page.request);
});

test("bisa dipasang: manifest, service worker, halaman offline; cache tidak memuat data", async ({ page, context }) => {
  await loginAs(page);
  await expect(page.locator('link[rel="manifest"]')).toHaveCount(1);
  const manifest = await (await page.request.get("/manifest.webmanifest")).json();
  expect(manifest).toMatchObject({ display: "standalone", start_url: "/ringkasan" });
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await page.reload();
  const cdp = await context.newCDPSession(page);
  const { installabilityErrors } = await cdp.send("Page.getInstallabilityErrors");
  // Konteks Playwright seperti penyamaran; hanya galat itu yang boleh tersisa.
  expect(installabilityErrors.filter((e) => e.errorId !== "in-incognito")).toEqual([]);
  const cached = () => page.evaluate(async () => (await Promise.all((await caches.keys()).map(async (k) => (await (await caches.open(k)).keys()).map((r) => new URL(r.url).pathname)))).flat().sort());
  await page.goto("/kontak");
  expect(await cached()).toEqual(["/icons/icon-192.png", "/offline.html"]);

  await context.setOffline(true);
  await page.goto("/ringkasan");
  await expect(page.getByRole("heading", { name: "Tidak ada koneksi" })).toBeVisible();
  await context.setOffline(false);
});

for (const [nama, size] of [["desktop", { width: 1440, height: 900 }], ["ponsel", { width: 390, height: 844 }]] as const) {
  test(`pita alarm kritis di semua halaman (${nama}), bertaut ke Pengaturan > Alarm`, async ({ page }) => {
    await page.setViewportSize(size);
    await loginAs(page);
    const strip = page.getByTestId("pita-alarm");
    await expect(strip).toHaveCount(0);
    expect((await page.request.post("/api/v1/demo/meta-stale", { data: { stale: true } })).ok()).toBe(true);
    for (const path of ["/kontak", "/target"]) {
      await page.goto(path);
      await expect(strip).toHaveAttribute("role", "alert");
      await expect(strip).toContainText("Alarm kritis: Meta terlambat");
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    }
    await strip.getByRole("link", { name: "Lihat alarm" }).click();
    await expect(page).toHaveURL(/\/pengaturan#alarm$/);
    await expect(page.getByTestId("panel-alarm")).toBeInViewport();
  });
}

test("peran tanpa akses alarm tidak melihat pita dan tidak memanggil API alarm", async ({ page }) => {
  await loginAs(page);
  await page.request.post("/api/v1/demo/meta-stale", { data: { stale: true } });
  const calls: string[] = [];
  page.on("request", (r) => r.url().includes("/api/v1/alerts") && calls.push(r.url()));
  await loginAs(page, "Marketing");
  await expect(page.getByTestId("pita-alarm")).toHaveCount(0);
  expect(calls).toEqual([]);
});
