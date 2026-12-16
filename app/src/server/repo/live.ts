import type { Repository } from "./types";

// Konektor live belum dibangun/divalidasi. Gagal keras agar tidak jatuh diam-diam ke data demo.
// Saat siap: `createPostgresRepository({ fixtures: false })` (src/server/repo/postgres.ts) sudah menolak
// data yang tabel aslinya belum ada (iklan, tugas, target) dengan NotAvailableError.
export function createLiveRepository(): Repository {
  throw new Error("Konektor live belum dikonfigurasi.");
}
