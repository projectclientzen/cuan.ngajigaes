// Inti perintah impor dan atur sandi, dipisah dari CLI agar bisa diuji.
import { audit } from "../../src/server/audit";
import { revokeAllSessions } from "../../src/server/auth-session";
import { hashPassword } from "../../src/server/db/password";
import { loadEnv } from "../../src/server/env";
import { assertSafeDatabaseUrl, redactUrl, resolveDatabaseUrl } from "../../src/server/db/url";
import { maybeOne, type Queryable } from "../../src/server/db/tx";
import { prosesKeputusan, type Hasil } from "./rencana";
import { periksaBerkas } from "./skema";
import { dalamSatuTransaksi } from "./transaksi";

export class Ditolak extends Error {}

/** APP_MODE test atau live dan URL database. Demo (atau APP_MODE kosong) ditolak. */
export function lingkungan(env: Record<string, string | undefined> = process.env): { mode: "test" | "live"; url: string } {
  const { mode } = loadEnv(env);
  if (mode === "demo") throw new Ditolak("Ditolak: APP_MODE=demo (atau belum diisi). Jalankan dengan APP_MODE=test (staging) atau APP_MODE=live (produksi).");
  const url = resolveDatabaseUrl(env);
  if (!url) throw new Ditolak("DATABASE_URL belum diatur.");
  assertSafeDatabaseUrl(url, env);
  return { mode, url };
}

export async function impor(sumber: string, opsi: { terapkan: boolean; env?: Record<string, string | undefined> }): Promise<Hasil & { mode: string; database: string }> {
  const { mode, url } = lingkungan(opsi.env);
  const p = periksaBerkas(sumber);
  if (!p.data) {
    throw new Ditolak([...(p.kosong.length ? ["Butir wajib masih kosong:", ...p.kosong.map((x) => `  - ${x}`)] : []), ...(p.galat.length ? ["Isian salah:", ...p.galat.map((x) => `  - ${x}`)] : [])].join("\n"));
  }
  if (p.data.contoh && mode === "live") throw new Ditolak("Ditolak: berkas masih bertanda contoh: true (nilai sintetis). Tidak boleh diterapkan di APP_MODE=live.");
  const data = p.data;
  const hasil = await dalamSatuTransaksi(url, { simpan: opsi.terapkan }, (tx) => prosesKeputusan(tx, data, opsi.terapkan));
  return { ...hasil, mode, database: redactUrl(url) };
}

export const SANDI_MIN = 12;

/** Atur atau ganti sandi satu pengguna: sesi lama dicabut, dicatat di audit log tanpa nilai sandi. */
export async function aturSandi(q: Queryable, login: string, sandi: string): Promise<void> {
  if (sandi.length < SANDI_MIN) throw new Ditolak(`Sandi minimal ${SANDI_MIN} karakter.`);
  const u = await maybeOne<{ id: string }>(q, "select id from users where login = $1 and active", [login.trim().toLowerCase()]);
  if (!u) throw new Ditolak("Pengguna aktif dengan login itu tidak ditemukan.");
  await q.query("update users set password_hash = $2 where id = $1", [u.id, await hashPassword(sandi)]);
  await revokeAllSessions(q, u.id, "revoked_admin");
  await audit(q, { action: "access.password.set", entity: "user", entityId: u.id, reason: "Diatur lewat CLI di server" });
}
