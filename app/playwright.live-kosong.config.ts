import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "@playwright/test";

// E2E "produksi kosong": APP_MODE=live, database baru, peran terpisah, satu pemilik dari aktivasi:impor, tanpa seed dan tanpa
// konektor. Butuh cluster lokal (npm run db:up) dan build (npm run build). Jalankan: npm run test:e2e:live-kosong
const port = Number(process.env.E2E_LIVE_PORT ?? 3102);

// Rahasia dan folder dibuat sekali; proses worker Playwright mewarisi process.env yang sama.
const acak = (nama: string, buat: () => string = () => randomBytes(32).toString("hex")) => (process.env[nama] ??= buat());
const dir = acak("NG_KOSONG_DIR", () => mkdtempSync(join(tmpdir(), "ng-kosong-")));
const dbUrl = (peran: "app" | "worker" | "migrate") =>
  `postgres://ngajigaes_${peran}:${acak(`NG_KOSONG_PW_${peran.toUpperCase()}`)}@127.0.0.1:${process.env.NG_PG_PORT ?? 54329}/ngajigaes_kosong`;

const env = {
  APP_MODE: "live",
  SESSION_SECRET: acak("NG_KOSONG_SESSION"),
  MFA_ENCRYPTION_KEY: acak("NG_KOSONG_MFA", () => randomBytes(32).toString("base64")),
  IDENTITY_KEY: acak("NG_KOSONG_IDENTITY"),
  CONNECTORS_ENABLED: "false",
  META_SYNC_ENABLED: "false",
  WOOWA_SEND_ENABLED: "false",
  ALERTS_ENABLED: "false",
  META_PURCHASE_VALUE_VALIDATED: "true",
  DATABASE_URL: dbUrl("app"),
};
dbUrl("worker");
dbUrl("migrate");

export default defineConfig({
  testDir: "tests/e2e-live-kosong",
  fullyParallel: false,
  workers: 1,
  timeout: 420_000,
  reporter: "list",
  use: { baseURL: `http://localhost:${port}`, trace: "off" },
  metadata: { env },
  webServer: {
    // Log web disimpan agar galat render server (yang tidak sampai ke browser) ikut menggagalkan tes.
    command: `npx tsx tests/e2e-live-kosong/siapkan.ts && npx next start -H 127.0.0.1 -p ${port} > "${join(dir, "web.log")}" 2>&1`,
    url: `http://localhost:${port}/masuk`,
    reuseExistingServer: false,
    timeout: 180_000,
    env,
    stderr: "pipe",
  },
});
