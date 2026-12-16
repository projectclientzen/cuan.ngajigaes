import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Queryable } from "./db/tx";

// ---------- TOTP (RFC 6238, HMAC-SHA1, 6 digit, langkah 30 detik) ----------

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export const TOTP_STEP_SEC = 30;
export const TOTP_DIGITS = 6;

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(s: string): Buffer {
  const clean = s.toUpperCase().replace(/[\s=-]/g, "");
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error("Base32 tidak valid.");
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function hotp(secret: Buffer, counter: number, digits = TOTP_DIGITS): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = createHmac("sha1", secret).update(msg).digest();
  const off = h[h.length - 1]! & 15;
  const bin = ((h[off]! & 0x7f) << 24) | (h[off + 1]! << 16) | (h[off + 2]! << 8) | h[off + 3]!;
  return String(bin % 10 ** digits).padStart(digits, "0");
}

export const totpStep = (nowMs: number): number => Math.floor(nowMs / 1000 / TOTP_STEP_SEC);
export const totp = (secret: Buffer, nowMs: number): string => hotp(secret, totpStep(nowMs));

const safeEq = (a: string, b: string): boolean => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Langkah waktu yang cocok (toleransi ±window langkah untuk selisih jam), atau null. Waktu konstan terhadap isi kode. */
export function matchTotp(secret: Buffer, code: string, nowMs: number, window = 1): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const now = totpStep(nowMs);
  let found: number | null = null;
  for (let d = -window; d <= window; d++) {
    if (safeEq(hotp(secret, now + d), code) && found === null) found = now + d;
  }
  return found;
}

// ---------- Enkripsi rahasia (AES-256-GCM, terikat ke id pengguna) ----------

/** Format: v1.<iv>.<tag>.<ciphertext> (base64url). AAD = id pengguna sehingga baris tidak bisa ditukar antarpengguna. */
export function encryptSecret(key: Buffer, plaintext: string, aad: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([c.update(plaintext, "utf8"), c.final()]);
  return ["v1", iv.toString("base64url"), c.getAuthTag().toString("base64url"), ct.toString("base64url")].join(".");
}

export function decryptSecret(key: Buffer, stored: string, aad: string): string {
  const [v, iv, tag, ct] = stored.split(".");
  if (v !== "v1" || !iv || !tag || !ct) throw new Error("Format rahasia MFA tidak dikenal.");
  const d = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([d.update(Buffer.from(ct, "base64url")), d.final()]).toString("utf8");
}

// ---------- Pendaftaran dan verifikasi ----------

export const ISSUER = "NgajiGaes";

export function otpauthUri(secretB32: string, account: string): string {
  const label = encodeURIComponent(`${ISSUER}:${account}`);
  return `otpauth://totp/${label}?secret=${secretB32}&issuer=${encodeURIComponent(ISSUER)}&algorithm=SHA1&digits=${TOTP_DIGITS}&period=${TOTP_STEP_SEC}`;
}

const hashRecovery = (code: string): string => createHash("sha256").update(normalizeRecovery(code)).digest("hex");
export const normalizeRecovery = (code: string): string => code.toLowerCase().replace(/[^a-z0-9]/g, "");

function newRecoveryCodes(n = 8): string[] {
  return Array.from({ length: n }, () => {
    const s = base32Encode(randomBytes(7)).slice(0, 10).toLowerCase();
    return `${s.slice(0, 5)}-${s.slice(5)}`;
  });
}

export class AlreadyEnrolledError extends Error {
  constructor() {
    super("MFA sudah terdaftar.");
    this.name = "AlreadyEnrolledError";
  }
}

export async function mfaStatus(q: Queryable, userId: string): Promise<{ enrolled: boolean; pending: boolean; recoveryLeft: number }> {
  const r = await q.query<{ confirmed_at: Date | null; n: number }>(
    "select confirmed_at, cardinality(recovery_hashes) as n from user_mfa where user_id = $1",
    [userId],
  );
  const row = r.rows[0];
  return { enrolled: !!row?.confirmed_at, pending: !!row && !row.confirmed_at, recoveryLeft: row?.confirmed_at ? row.n : 0 };
}

/** Mulai pendaftaran: rahasia baru (menimpa pendaftaran yang belum terkonfirmasi). Ditolak bila sudah terkonfirmasi. */
export async function startEnrollment(q: Queryable, key: Buffer, user: { id: string; login: string }): Promise<{ secret: string; uri: string }> {
  const secret = base32Encode(randomBytes(20));
  const enc = encryptSecret(key, secret, user.id);
  const r = await q.query(
    `insert into user_mfa (user_id, secret_enc, confirmed_at, last_used_step) values ($1, $2, null, null)
     on conflict (user_id) do update set secret_enc = excluded.secret_enc, enrolled_at = now(), last_used_step = null, recovery_hashes = '{}'
       where user_mfa.confirmed_at is null`,
    [user.id, enc],
  );
  if (r.rowCount === 0) throw new AlreadyEnrolledError();
  return { secret, uri: otpauthUri(secret, user.login) };
}

async function loadSecret(q: Queryable, key: Buffer, userId: string, confirmedOnly: boolean): Promise<{ secret: Buffer; lastStep: number | null } | null> {
  const r = await q.query<{ secret_enc: string; last_used_step: string | null }>(
    `select secret_enc, last_used_step from user_mfa where user_id = $1 ${confirmedOnly ? "and confirmed_at is not null" : "and confirmed_at is null"}`,
    [userId],
  );
  const row = r.rows[0];
  if (!row) return null;
  return { secret: base32Decode(decryptSecret(key, row.secret_enc, userId)), lastStep: row.last_used_step === null ? null : Number(row.last_used_step) };
}

/** Konfirmasi pendaftaran dengan kode pertama. Mengembalikan kode cadangan sekali (hanya hash yang disimpan), atau null bila kode salah. */
export async function confirmEnrollment(q: Queryable, key: Buffer, userId: string, code: string, nowMs: number): Promise<{ recoveryCodes: string[] } | null> {
  const s = await loadSecret(q, key, userId, false);
  if (!s) return null;
  const step = matchTotp(s.secret, code, nowMs);
  if (step === null) return null;
  const codes = newRecoveryCodes();
  const r = await q.query(
    `update user_mfa set confirmed_at = now(), last_used_step = $2, recovery_hashes = $3::text[]
      where user_id = $1 and confirmed_at is null`,
    [userId, step, codes.map(hashRecovery)],
  );
  return r.rowCount === 1 ? { recoveryCodes: codes } : null;
}

export type MfaProof = { kind: "totp"; code: string } | { kind: "recovery"; code: string };

/** Verifikasi bukti MFA. Kode TOTP tidak dapat dipakai ulang (langkah harus lebih besar dari yang terakhir); kode cadangan sekali pakai. */
export async function verifyMfa(q: Queryable, key: Buffer, userId: string, proof: MfaProof, nowMs: number): Promise<boolean> {
  if (proof.kind === "recovery") {
    const r = await q.query(
      `update user_mfa set recovery_hashes = array_remove(recovery_hashes, $2)
        where user_id = $1 and confirmed_at is not null and $2 = any(recovery_hashes)`,
      [userId, hashRecovery(proof.code)],
    );
    return r.rowCount === 1;
  }
  const s = await loadSecret(q, key, userId, true);
  if (!s) return false;
  const step = matchTotp(s.secret, proof.code, nowMs);
  if (step === null) return false;
  const r = await q.query(
    "update user_mfa set last_used_step = $2 where user_id = $1 and (last_used_step is null or last_used_step < $2)",
    [userId, step],
  );
  return r.rowCount === 1;
}

/** Cabut pendaftaran (administratif; pemanggil wajib memverifikasi izin access.manage + MFA segar dan mencatat audit). */
export async function resetMfa(q: Queryable, userId: string): Promise<void> {
  await q.query("delete from user_mfa where user_id = $1", [userId]);
}
