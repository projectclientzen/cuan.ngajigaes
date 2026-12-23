import { createPostgresRepository } from "./postgres";
import type { Repository } from "./types";

// Produksi: PostgreSQL saja, tanpa fixture. Sebelum konektor menyala, daftar kosong dan status "menunggu validasi".
export function createLiveRepository(): Repository {
  return createPostgresRepository({ fixtures: false, live: true });
}
