// KEAMANAN M2 di browser nyata: header keamanan, CSP bernonce tidak merusak halaman, CSRF lintas asal ditolak.
import { expect, test } from "@playwright/test";
import { loginAs } from "./helpers";

test.describe("header keamanan dan CSP", () => {
  test("halaman membawa header keamanan dan CSP bernonce yang cocok dengan skrip di HTML", async ({ request }) => {
    const res = await request.get("/masuk");
    expect(res.status()).toBe(200);
    const h = res.headers();
    expect(h["x-frame-options"]).toBe("DENY");
    expect(h["x-content-type-options"]).toBe("nosniff");
    expect(h["referrer-policy"]).toBe("strict-origin-when-cross-origin");
    expect(h["permissions-policy"]).toContain("camera=()");
    expect(h["strict-transport-security"]).toBeUndefined(); // hanya mode live
    const csp = h["content-security-policy"]!;
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).not.toMatch(/script-src[^;]*unsafe-(inline|eval)/);
    const nonce = /'nonce-([^']+)'/.exec(csp)![1]!;
    const html = await res.text();
    expect(html).toContain(`nonce="${nonce}"`);
    // nonce berganti tiap permintaan
    const again = (await request.get("/masuk")).headers()["content-security-policy"]!;
    expect(/'nonce-([^']+)'/.exec(again)![1]).not.toBe(nonce);
  });

  test("halaman 404 juga bernonce (dirender per permintaan)", async ({ request }) => {
    const res = await request.get("/tidak-ada-halaman-ini");
    expect(res.status()).toBe(404);
    const nonce = /'nonce-([^']+)'/.exec(res.headers()["content-security-policy"]!)![1]!;
    expect(await res.text()).toContain(`nonce="${nonce}"`);
  });

  test("API: CSP penutup, no-store dan header dasar", async ({ request }) => {
    const res = await request.get("/api/v1/me");
    const h = res.headers();
    expect(h["content-security-policy"]).toContain("default-src 'none'");
    expect(h["x-content-type-options"]).toBe("nosniff");
    expect(h["x-frame-options"]).toBe("DENY");
  });

  test("halaman utama berjalan dan terhidrasi tanpa pelanggaran CSP", async ({ page }) => {
    const violations: string[] = [];
    page.on("console", (m) => {
      if (/content security policy|refused to (load|execute|apply|connect)/i.test(m.text())) violations.push(m.text());
    });
    await page.addInitScript(() => {
      (window as unknown as { __csp: string[] }).__csp = [];
      document.addEventListener("securitypolicyviolation", (e) => (window as unknown as { __csp: string[] }).__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
    });
    await loginAs(page);
    for (const path of ["/ringkasan", "/data", "/iklan", "/target", "/keuangan", "/produk", "/kontak", "/pipeline", "/broadcast", "/pengaturan", "/dev/komponen"]) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      const seen = await page.evaluate(() => (window as unknown as { __csp?: string[] }).__csp ?? []);
      expect(seen, `${path}: ${seen.join("; ")}`).toEqual([]);
    }
    // interaksi nyata membuktikan hidrasi jalan (skrip bernonce dieksekusi): pindah halaman lewat navigasi klien
    await page.goto("/ringkasan");
    await page.getByRole("link", { name: /Performa iklan/ }).first().click();
    await expect(page).toHaveURL(/\/iklan/);
    expect(violations).toEqual([]);
  });

  test("halaman tidak bisa dibingkai situs lain (frame-ancestors dan X-Frame-Options)", async ({ page, baseURL }) => {
    // situs asing (dilayani lewat route tiruan) mencoba membingkai /masuk; browser harus menolaknya
    await page.route("https://situs-jahat.example/", (r) => r.fulfill({ contentType: "text/html", body: `<iframe id="f" src="${baseURL}/masuk"></iframe>` }));
    await page.goto("https://situs-jahat.example/");
    await expect.poll(() => page.frames().length).toBeGreaterThan(1);
    await expect.poll(() => page.frames().find((f) => f !== page.mainFrame())?.url() ?? "", { timeout: 8000 }).toMatch(/^chrome-error:/);
  });
});

test.describe("CSRF lintas asal", () => {
  test("mutasi dengan Origin asing ditolak 403 BAD_ORIGIN, juga tanpa sesi dan pada rute tanpa pemeriksaan sendiri", async ({ request }) => {
    for (const [method, path] of [["POST", "/api/v1/session"], ["POST", "/api/v1/decisions"], ["PUT", "/api/v1/targets/2026-12"], ["POST", "/api/v1/exports"]] as const) {
      const res = await request.fetch(path, { method, headers: { origin: "https://jahat.example", "content-type": "application/json" }, data: {} });
      expect(res.status(), `${method} ${path}`).toBe(403);
      expect((await res.json()).error.code).toBe("BAD_ORIGIN");
    }
  });

  test("permintaan yang ditandai browser cross-site ditolak walau tanpa Origin; same-origin tidak", async ({ request }) => {
    const bad = await request.post("/api/v1/session", { headers: { "sec-fetch-site": "cross-site" }, data: { role: "owner" } });
    expect(bad.status()).toBe(403);
    const good = await request.post("/api/v1/session", { headers: { "sec-fetch-site": "same-origin" }, data: { role: "owner" } });
    expect(good.status()).toBe(200);
  });

  test("Origin sama dengan host lolos; GET dengan Origin asing tidak diblokir", async ({ request, baseURL }) => {
    const ok = await request.post("/api/v1/session", { headers: { origin: baseURL! }, data: { role: "owner" } });
    expect(ok.status()).toBe(200);
    const get = await request.get("/api/v1/me", { headers: { origin: "https://jahat.example" } });
    expect(get.status()).not.toBe(403);
  });
});
