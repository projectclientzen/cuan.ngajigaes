// Potret semua layar NgajiGaes (mode demo) untuk galeri preview. Pakai: node shoot.cjs <dir-app> <port>
const path = require("path");
const { chromium } = require(path.join(process.argv[2], "node_modules/playwright"));
const fs = require("fs");
const base = `http://localhost:${process.argv[3] || 3200}`;
const out = path.join(__dirname, "site/img");
const ROUTES = [
  ["masuk", "/masuk", "Masuk", false],
  ["ringkasan", "/ringkasan", "Ringkasan", true],
  ["keuangan", "/keuangan", "Keuangan", true],
  ["target", "/target", "Target bulanan", true],
  ["produk", "/produk", "Produk & tes", true],
  ["iklan", "/iklan", "Performa iklan", true],
  ["kontak", "/kontak", "Kontak", true],
  ["pipeline", "/pipeline", "Pipeline CRM", true],
  ["peta", "/peta-produk", "Peta Produk", true],
  ["broadcast", "/broadcast", "Broadcast", true],
  ["data", "/data", "Penjelajah data", true],
  ["order", "/data/NG15790", "Detail order", true],
  ["pengaturan", "/pengaturan", "Pengaturan", true],
];
(async () => {
  const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
  const shots = [];
  for (const [w, h, tag] of [[1440, 900, "d"], [390, 844, "m"]]) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    await page.goto(base + "/masuk");
    await page.screenshot({ path: path.join(out, `masuk-${tag}.jpg`), type: "jpeg", quality: 70 });
    await page.getByRole("button", { name: /Masuk ke simulasi/ }).first().click();
    await page.waitForURL(/ringkasan/);
    for (const [key, url, , auth] of ROUTES) {
      if (!auth) continue;
      await page.goto(base + url, { waitUntil: "networkidle" }).catch(() => {});
      await page.waitForTimeout(600);
      await page.screenshot({ path: path.join(out, `${key}-${tag}.jpg`), type: "jpeg", quality: 70, fullPage: true });
    }
    await ctx.close();
  }
  await browser.close();
  fs.writeFileSync(path.join(__dirname, "routes.json"), JSON.stringify(ROUTES.map(([k, u, l]) => ({ k, u, l }))));
  console.log("ok");
})().catch((e) => { console.error(e); process.exit(1); });
