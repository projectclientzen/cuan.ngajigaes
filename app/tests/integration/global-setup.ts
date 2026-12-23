import { randomBytes } from "node:crypto";
import type { TestProject } from "vitest/node";
import { assertSafeDatabaseUrl, resolveDatabaseUrl, withDatabase } from "../../src/server/db/url";
import { createDatabase, dropDatabase } from "../../scripts/lib/admin";
import { migrate } from "../../scripts/lib/migrate";
import { setupRoles } from "../../scripts/lib/roles";
import { SEED_USERS, seedTestData } from "../../scripts/lib/seed";
import { asRole, testRolePasswords } from "./roles-helpers";

declare module "vitest" {
  export interface ProvidedContext {
    /** URL DB sementara yang sudah dimigrasi dan di-seed, sebagai peran aplikasi (ngajigaes_app). */
    seededUrl: string;
    /** DB yang sama sebagai superuser, hanya untuk menyiapkan dan memeriksa fixture. */
    seededAdminUrl: string;
    /** URL server (database apa pun) untuk membuat DB sementara tambahan. */
    serverUrl: string;
    /** Sandi seed (acak per run). */
    seedPasswords: Record<string, string>;
  }
}

export default async function setup(project: TestProject) {
  const base = resolveDatabaseUrl();
  if (!base) throw new Error("DATABASE_URL belum diatur. Jalankan `npm run db:up` dulu (cluster uji port 54329).");
  assertSafeDatabaseUrl(base);
  const name = `ng_it_${process.pid}_${randomBytes(3).toString("hex")}`;
  await createDatabase(base, name);
  const url = withDatabase(base, name);
  // Urutan produksi: db:roles (superuser), lalu migrasi dan seed oleh peran migrasi yang bukan superuser.
  await setupRoles(url, testRolePasswords(base));
  const owner = asRole(url, "migrate");
  await migrate(owner);
  const passwords = Object.fromEntries(SEED_USERS.map((u) => [u.login, randomBytes(9).toString("base64url")]));
  await seedTestData(owner, passwords);
  project.provide("seededUrl", asRole(url, "app"));
  project.provide("seededAdminUrl", url);
  project.provide("serverUrl", base);
  project.provide("seedPasswords", passwords);
  return async () => {
    await dropDatabase(base, name);
  };
}
