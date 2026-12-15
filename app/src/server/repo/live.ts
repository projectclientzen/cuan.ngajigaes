import type { Repository } from "./types";

// Konektor live belum dibangun/divalidasi (P2+). Gagal keras agar tidak jatuh diam-diam ke data demo.
export function createLiveRepository(): Repository {
  throw new Error("Konektor live belum dikonfigurasi.");
}
