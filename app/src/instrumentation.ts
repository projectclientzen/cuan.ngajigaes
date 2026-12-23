// Gagalkan startup server bila konfigurasi tidak valid (terutama mode live).
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { getEnv } = await import("@/server/env");
    const env = getEnv();
    if (env.mode !== "demo") {
      const { getPool } = await import("@/server/db/pool");
      const { warnPendingMigrations } = await import("@/server/db/migration-status");
      try {
        void warnPendingMigrations("web", getPool()); // tidak menahan startup
      } catch {
        // DATABASE_URL belum siap: permintaan pertama yang akan melaporkannya.
      }
    }
  }
}
