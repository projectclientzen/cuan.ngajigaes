// Inti perintah impor dan atur sandi, dipisah dari CLI agar bisa diuji.
import { randomInt } from "node:crypto";
import { audit } from "../../src/server/audit";
import { RESERVED_LOGIN_RE } from "../../src/server/auth-login";
import { revokeAllSessions } from "../../src/server/auth-session";
import { hashPassword, SANDI_MIN } from "../../src/server/db/password";
import { loadEnv } from "../../src/server/env";
import { emergencyMfaReset } from "../lib/mfa-reset";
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
  const uji = mode === "live" ? data["B2.1"].filter((o) => RESERVED_LOGIN_RE.test(o.login)).map((o) => o.login) : [];
  if (uji.length) throw new Ditolak(`Ditolak: ${uji.join(", ")} adalah akun uji (domain .test/.example). Tidak boleh dibuat di APP_MODE=live.`);
  const tanpaId = mode === "live" ? data["B1.1"].filter((t) => !t.id_scalev).map((t) => t.kode) : [];
  if (tanpaId.length) throw new Ditolak(`Ditolak: B1.1 toko ${tanpaId.join(", ")} belum berisi id_scalev (ID toko Scalev asli: angka atau store_xxx). Wajib di APP_MODE=live.`);
  const hasil = await dalamSatuTransaksi(url, { simpan: opsi.terapkan }, (tx) => prosesKeputusan(tx, data, opsi.terapkan));
  return { ...hasil, mode, database: redactUrl(url) };
}

export { SANDI_MIN };

/** Atur atau ganti sandi satu pengguna: sesi lama dicabut, dicatat di audit log tanpa nilai sandi. */
export async function aturSandi(q: Queryable, login: string, sandi: string): Promise<void> {
  if (sandi.length < SANDI_MIN) throw new Ditolak(`Sandi minimal ${SANDI_MIN} karakter.`);
  const u = await maybeOne<{ id: string }>(q, "select id from users where login = $1 and active", [login.trim().toLowerCase()]);
  if (!u) throw new Ditolak("Pengguna aktif dengan login itu tidak ditemukan.");
  await q.query(
    "update users set password_hash = $2, password_must_change = false, temp_password_expires_at = null, temp_password_used_at = null where id = $1",
    [u.id, await hashPassword(sandi)],
  );
  await revokeAllSessions(q, u.id, "revoked_admin");
  await audit(q, { action: "access.password.set", entity: "user", entityId: u.id, reason: "Diatur lewat CLI di server" });
}

export const SANDI_SEMENTARA_JAM = 24;
/** Tanpa i, l, o, 0 dan 1: sandi ini disalin atau diketik ulang dari chat. */
const ABJAD = "abcdefghjkmnpqrstuvwxyz23456789";

/** 4 kelompok x 5 karakter dari 31 huruf (sekitar 99 bit). */
export const sandiAcak = (): string => Array.from({ length: 4 }, () => Array.from({ length: 5 }, () => ABJAD[randomInt(ABJAD.length)]).join("")).join("-");

/**
 * Sandi sementara sekali pakai, wajib diganti saat masuk. Mengembalikan sandi ke pemanggil (CLI mencetaknya sekali);
 * yang disimpan hanya hash. Semua sesi pengguna dicabut. `resetMfa` juga menghapus authenticator (R-50):
 * satu-satunya jalan pulih tanpa terminal bila HP hilang atau orang lain lebih dulu mendaftarkan authenticator.
 * Panggil di dalam transaksi.
 */
export async function sandiSementara(
  q: Queryable,
  login: string,
  now: Date = new Date(),
  opsi: { resetMfa?: boolean } = {},
): Promise<{ sandi: string; berlakuSampai: Date; mfaSejak: Date | null }> {
  const u = await maybeOne<{ id: string; mfa_sejak: Date | null }>(
    q,
    "select id, (select confirmed_at from user_mfa m where m.user_id = users.id) as mfa_sejak from users where login = $1 and active",
    [login.trim().toLowerCase()],
  );
  if (!u) throw new Ditolak("Pengguna aktif dengan login itu tidak ditemukan.");
  const sandi = sandiAcak();
  const berlakuSampai = new Date(now.getTime() + SANDI_SEMENTARA_JAM * 3600_000);
  await q.query(
    "update users set password_hash = $2, password_must_change = true, temp_password_expires_at = $3, temp_password_used_at = null where id = $1",
    [u.id, await hashPassword(sandi), berlakuSampai],
  );
  await revokeAllSessions(q, u.id, "revoked_admin", { now });
  if (opsi.resetMfa) await emergencyMfaReset(q, login);
  await audit(q, { action: "auth.temp_password_issued", entity: "user", entityId: u.id, reason: "Diterbitkan lewat CLI di server", after: { expires_at: berlakuSampai.toISOString() } });
  return { sandi, berlakuSampai, mfaSejak: opsi.resetMfa ? null : u.mfa_sejak };
}
