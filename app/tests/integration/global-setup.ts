import { randomBytes } from "node:crypto";
import type { TestProject } from "vitest/node";
import { assertSafeDatabaseUrl, resolveDatabaseUrl, withDatabase } from "../../src/server/db/url";
import { createDatabase, dropDatabase } from "../../scripts/lib/admin";
import { migrate } from "../../scripts/lib/migrate";
import { SEED_USERS, seedTestData } from "../../scripts/lib/seed";

declare module "vitest" {
  export interface ProvidedContext {
    /** URL DB sementara yang sudah dimigrasi dan di-seed. */
    seededUrl: string;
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
  await migrate(url);
  const passwords = Object.fromEntries(SEED_USERS.map((u) => [u.login, randomBytes(9).toString("base64url")]));
  await seedTestData(url, passwords);
  project.provide("seededUrl", url);
  project.provide("serverUrl", base);
  project.provide("seedPasswords", passwords);
  return async () => {
    await dropDatabase(base, name);
  };
}
