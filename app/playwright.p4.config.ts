import { readFileSync } from "node:fs";
import { defineConfig } from "@playwright/test";

// E2E P4: aplikasi dijalankan dengan APP_MODE=test terhadap PostgreSQL uji (npm run db:up, db:migrate, db:seed:test).
// Port terpisah dari e2e demo. Jalankan: npm run test:e2e:p4
const port = Number(process.env.E2E_P4_PORT ?? 3101);
const databaseUrl = process.env.DATABASE_URL ?? readFileSync(".pgdata/database-url", "utf8").trim();

export default defineConfig({
  testDir: "tests/e2e-p4",
  fullyParallel: false,
  workers: 1,
  reporter: "list",
  use: { baseURL: `http://localhost:${port}`, trace: "retain-on-failure" },
  webServer: {
    command: `npx next start -H 127.0.0.1 -p ${port}`,
    url: `http://localhost:${port}/masuk`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: { APP_MODE: "test", SESSION_SECRET: "e2e-p4-only-secret-not-for-use-0123456789abcdef", DATABASE_URL: databaseUrl },
  },
  metadata: { databaseUrl: "tersembunyi" },
});
