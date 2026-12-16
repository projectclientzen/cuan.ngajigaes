import { defineConfig } from "@playwright/test";

// E2E_PORT memisahkan server uji bila beberapa pekerjaan berjalan bersamaan.
const port = Number(process.env.E2E_PORT ?? 3100);

export default defineConfig({
  testDir: "tests/e2e",
  fullyParallel: false,
  workers: 1,
  reporter: "list",
  use: { baseURL: `http://localhost:${port}`, trace: "retain-on-failure" },
  webServer: {
    command: `npx next start -H 127.0.0.1 -p ${port}`,
    url: `http://localhost:${port}/masuk`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: { APP_MODE: "demo", SESSION_SECRET: "e2e-only-secret-not-for-use-0123456789abcdef" },
  },
});
