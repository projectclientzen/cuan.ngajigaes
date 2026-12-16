import { getEnv } from "../env";
import { createDemoRepository } from "./demo";
import { createLiveRepository } from "./live";
import { createPostgresRepository } from "./postgres";
import type { Repository } from "./types";

let repo: Repository | undefined;

/**
 * demo : data sintetis in-memory, tanpa PostgreSQL.
 * test : PostgreSQL uji (DATABASE_URL atau cluster lokal db:up) berisi data sintetis; melempar bila DB tidak ada.
 * live : konektor nyata (belum dikonfigurasi).
 */
export function getRepository(): Repository {
  if (repo) return repo;
  const mode = getEnv().mode;
  repo = mode === "live" ? createLiveRepository() : mode === "test" ? createPostgresRepository({ fixtures: true }) : createDemoRepository();
  return repo;
}

export { createPostgresRepository } from "./postgres";
export { NotAvailableError, StoreNotFoundError } from "./types";
export type { Repository } from "./types";
