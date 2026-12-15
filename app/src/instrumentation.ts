// Gagalkan startup server bila konfigurasi tidak valid (terutama mode live).
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { getEnv } = await import("@/server/env");
    getEnv();
  }
}
