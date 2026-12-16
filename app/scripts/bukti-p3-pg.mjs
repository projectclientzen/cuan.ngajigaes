// Bukti visual P3 dari data PostgreSQL uji (APP_MODE=test). Pakai: node scripts/bukti-p3-pg.mjs (server test jalan di PORT, default 3101).
// Membaca sandi dari .pgdata/seed-credentials.json (tidak masuk git). Menulis ke ../bukti/P3-keuangan/pg-*.png.
import { chromium } from "playwright";
import pg from "pg";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const { Client } = pg;
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const PORT = process.env.PORT || "3101";
const BASE = `http://localhost:${PORT}`;
const OUT = path.resolve(__dirname, "../../bukti/P3-keuangan");
const creds = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../.pgdata/seed-credentials.json"), "utf8"));
const SIZES = [[1440, 1120, "1440"], [390, 844, "390"]];

async function login(page, user) {
  await page.context().clearCookies();
  await page.goto(`${BASE}/masuk`);
  await page.fill("#login", user);
  await page.fill("#password", creds[user]);
  await page.getByRole("button", { name: /^Masuk/ }).first().click();
  await page.waitForURL(/\/ringkasan/);
}

async function shot(page, name, url, ready) {
  for (const [w, h, s] of SIZES) {
    await page.setViewportSize({ width: w, height: h });
    await page.goto(`${BASE}${url}`);
    await ready(page);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: path.join(OUT, `pg-${name}-${s}.png`), fullPage: true });
  }
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
  const page = await browser.newPage();
  await login(page, "finance@ngajigaes.test");
  await shot(page, "keuangan", "/keuangan", (p) => p.getByRole("region", { name: "Laba rugi" }).getByText("Rp28.176.825").waitFor());
  await shot(page, "pencairan", "/keuangan?tab=pencairan", (p) => p.getByText("SIM-PO-001").waitFor());
  await shot(page, "rekonsiliasi", "/keuangan?tab=rekonsiliasi", (p) => p.getByText("Belum diperiksa").first().waitFor());
  await shot(page, "biaya", "/keuangan?tab=biaya", (p) => p.getByRole("table", { name: "HPP per SKU" }).getByText("Rp12.000").first().waitFor());

  // Laba sementara: order lunas tanpa HPP (disisipkan lalu dihapus lagi).
  const db = new Client({ connectionString: fs.readFileSync(path.resolve(__dirname, "../.pgdata/database-url"), "utf8").trim() });
  await db.connect();
  const store = (await db.query("select id from stores where code = 'store-demo'")).rows[0].id;
  const prod = (await db.query("insert into products (sku, name, price) values ('BUKTI-TANPA-HPP', 'Kelas Baru Tanpa HPP', 1000) returning id")).rows[0].id;
  await db.query("insert into product_map (product_id, store_id, external_variant_id) values ($1, $2, 'bukti-tanpa-hpp')", [prod, store]);
  const o = (await db.query("insert into orders (store_id, external_id, ordered_at, order_status, payment_status, paid_at, goods_net, invoice_total, last_event_at) values ($1, 'BUKTI-NOHPP', '2026-12-12T10:00:00+07:00', 'confirmed', 'paid', '2026-12-12T10:05:00+07:00', 1000, 1000, now()) returning id", [store])).rows[0].id;
  await db.query("insert into order_items (store_id, order_id, product_id, external_line, qty, line_net) values ($1, $2, $3, 'L1', 1, 1000)", [store, o, prod]);
  try {
    await shot(page, "laba-sementara", "/keuangan", (p) => p.getByText("Laba ini sementara").waitFor());
  } finally {
    await db.query("delete from order_items where order_id = $1", [o]);
    await db.query("delete from orders where id = $1", [o]);
    await db.query("delete from product_map where product_id = $1", [prod]);
    await db.query("delete from products where id = $1", [prod]);
    await db.end();
  }
  await login(page, "cs.b@ngajigaes.test");
  await shot(page, "akses-ditolak-cs", "/keuangan", (p) => p.getByRole("heading", { name: "Akses dibatasi" }).waitFor());
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
