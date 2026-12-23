import { Client } from "pg";

/**
 * Uji beban tidak punya authenticator: tandai sesi pemilik lolos MFA langsung di DB beban, supaya gerbang sesi
 * pemilik (R-48) tidak mengubah semua permintaan menjadi 403. Menolak database selain ngajigaes_perf*.
 */
export async function lolosMfaPemilik(dbUrl: string): Promise<void> {
  if (!new URL(dbUrl).pathname.startsWith("/ngajigaes_perf")) throw new Error("Hanya untuk database ngajigaes_perf*.");
  const pg = new Client({ connectionString: dbUrl });
  await pg.connect();
  await pg.query("update auth_sessions set mfa_verified_at = now() - interval '1 day' where revoked_at is null and user_id in (select id from users where 'owner' = any(roles))");
  await pg.end();
}
