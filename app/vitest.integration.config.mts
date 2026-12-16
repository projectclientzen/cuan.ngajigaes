import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

// Tes integrasi: butuh PostgreSQL uji (npm run db:up). Tiap run membuat database sementara sendiri
// (migrasi + seed) sehingga aman dijalankan bersamaan dengan agen/proses lain.
export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    include: ["tests/integration/**/*.test.ts"],
    environment: "node",
    globalSetup: ["tests/integration/global-setup.ts"],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
