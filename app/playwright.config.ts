import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "tests/e2e",
  fullyParallel: false,
  workers: 1,
  reporter: "list",
  use: { baseURL: "http://localhost:3100", trace: "retain-on-failure" },
  webServer: {
    command: "npm run start",
    url: "http://localhost:3100/masuk",
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: { APP_MODE: "demo", SESSION_SECRET: "e2e-only-secret-not-for-use-0123456789abcdef" },
  },
});
