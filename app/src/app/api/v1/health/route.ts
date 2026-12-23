// Kesehatan, publik tanpa sesi: hanya status dan nomor migrasi. Galat tidak pernah dikirim ke klien.
import { json } from "@/server/auth";
import { migrationStatus, type MigrationStatus } from "@/server/db/migration-status";
import { getPool } from "@/server/db/pool";
import { getEnv } from "@/server/env";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  if (getEnv().mode === "demo") return json({ status: "ok", migrations: null });
  let migrations: MigrationStatus | null = null;
  try {
    migrations = await migrationStatus(getPool());
  } catch {
    return json({ status: "degraded", migrations }, { status: 503 });
  }
  return json({ status: migrations.pending > 0 ? "degraded" : "ok", migrations });
}
