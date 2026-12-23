// Gagalkan startup server bila konfigurasi tidak valid (terutama mode live).
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { getEnv } = await import("@/server/env");
    let env: ReturnType<typeof getEnv>;
    try {
      env = getEnv();
    } catch (e) {
      console.error(e instanceof Error ? e.message : e);
      process.exit(1); // tanpa ini Next tetap mendengarkan dan menjawab 500
    }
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
