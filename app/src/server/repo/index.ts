import { getEnv } from "../env";
import { createDemoRepository } from "./demo";
import { createLiveRepository } from "./live";
import { createPostgresRepository } from "./postgres";
import type { Repository } from "./types";

// Satu repository per proses dan konfigurasi. Next dapat memuat modul ini beberapa kali (satu salinan per rute), jadi
// instance disimpan di globalThis: cache daftar order di dalamnya harus dipakai bersama oleh semua rute.
const g = globalThis as { __ngRepo?: { key: string; repo: Repository } };

/**
 * demo : data sintetis in-memory, tanpa PostgreSQL.
 * test : PostgreSQL uji (DATABASE_URL atau cluster lokal db:up) berisi data sintetis; melempar bila DB tidak ada.
 * live : konektor nyata (belum dikonfigurasi).
 */
export function getRepository(): Repository {
  const mode = getEnv().mode;
  const key = `${mode}|${process.env.DATABASE_URL ?? ""}`;
  if (g.__ngRepo?.key === key) return g.__ngRepo.repo;
  const repo = mode === "live" ? createLiveRepository() : mode === "test" ? createPostgresRepository({ fixtures: true }) : createDemoRepository();
  g.__ngRepo = { key, repo };
  return repo;
}

export { createPostgresRepository } from "./postgres";
export { NotAvailableError, StoreNotFoundError } from "./types";
export type { Repository } from "./types";
