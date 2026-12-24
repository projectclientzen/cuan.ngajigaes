import type { Pool } from "pg";
import { audit, auditBestEffort } from "./audit";
import { hmacId } from "./auth-keys";
import { mfaStatus, verifyMfa, type MfaProof } from "./auth-mfa";
import { ACCOUNT_POLICY, IP_POLICY, MFA_POLICY, clearBucket, recordFailure, retryAfterSec } from "./auth-ratelimit";
import { createSession, loadAccess, revokeSession } from "./auth-session";
import { hashPassword, verifyPassword } from "./db/password";
import { withTx } from "./db/tx";
import { createTrustedDevice, hasTrustedDevice, useTrustedDevice } from "./trusted-device";

export interface LoginInput {
  login: string;
  password: string;
  /** Kode TOTP atau kode cadangan; wajib bila users.mfa_required dan MFA sudah terdaftar. */
  code?: string;
  /** "Ingat perangkat ini": hanya berlaku bila kode pada login ini benar. */
  remember?: boolean;
  /** Token cookie perangkat tepercaya. */
  deviceToken?: string | null;
  ip: string | null;
  userAgent: string | null;
  /** Sesi lama pada cookie; dicabut saat masuk (rotasi id sesi, mencegah fiksasi sesi). */
  previousSessionId?: string | null;
  mfaKey: Buffer;
  /** Mode live: akun simulasi/uji (domain cadangan RFC 2606 seperti .test) ditolak walau ada di tabel users. */
  live?: boolean;
  now?: Date;
}

export type LoginResult =
  | { status: "ok"; sessionId: string; expiresAt: Date; userId: string; role: string; storeCode: string; mfaEnrollRequired: boolean; passwordChangeRequired: boolean; deviceToken: string | null }
  | { status: "invalid" }
  | { status: "blocked"; retryAfterSec: number }
  | { status: "mfa_required" }
  /** Sandi sementara benar, tetapi sudah lewat 24 jam atau sudah dipakai masuk. */
  | { status: "temp_dead"; used: boolean }
  | { status: "no_access" };

// Hash tiruan agar waktu respons login tidak membedakan pengguna yang ada dan yang tidak.
let dummyHash: Promise<string> | undefined;
const getDummyHash = () => (dummyHash ??= hashPassword("sandi-tiruan-untuk-waktu-konstan"));

const normLogin = (s: string) => s.trim().toLowerCase();

/** Domain cadangan RFC 2606/6761: tidak pernah menjadi alamat sungguhan, jadi hanya mungkin akun seed uji atau demo. */
export const RESERVED_LOGIN_RE = /(\.|@)(test|example|invalid|localhost)$/i;

const MFA_PROOF = (code: string): MfaProof => (/^\d{6}$/.test(code.trim()) ? { kind: "totp", code: code.trim() } : { kind: "recovery", code });

// Percobaan per akun berjalan satu per satu: tanpa antrean, permintaan serentak membaca bucket sebelum satu kegagalan
// pun tercatat. shortcut: per proses; bila web dijalankan lebih dari satu replika, pindahkan hitungan ke database.
const antrean = new Map<string, Promise<unknown>>();

export function loginWithPassword(pool: Pool, input: LoginInput): Promise<LoginResult> {
  const key = normLogin(input.login);
  const giliran = (antrean.get(key) ?? Promise.resolve()).then(() => cobaLogin(pool, input));
  const ekor: Promise<unknown> = giliran.catch(() => undefined).finally(() => {
    if (antrean.get(key) === ekor) antrean.delete(key);
  });
  antrean.set(key, ekor);
  return giliran;
}

async function cobaLogin(pool: Pool, input: LoginInput): Promise<LoginResult> {
  const now = input.now ?? new Date();
  const login = normLogin(input.login);
  const acctBucket = `login:acct:${hmacId("login", login)}`;
  const ipBucket = input.ip ? `login:ip:${hmacId("ip", input.ip)}` : null;
  const buckets = ipBucket ? [acctBucket, ipBucket] : [acctBucket];
  const loginId = hmacId("login", login).slice(0, 12);
  const ipHash = input.ip ? hmacId("ip", input.ip) : null;
  const uaHash = input.userAgent ? hmacId("ua", input.userAgent.slice(0, 300)) : null;

  const wait = await retryAfterSec(pool, buckets, now);
  if (wait > 0) {
    await auditBestEffort({ action: "auth.login_blocked", entity: "session", reason: "Terlalu banyak percobaan", after: { login_id: loginId, retry_after_sec: wait } }, pool);
    return { status: "blocked", retryAfterSec: wait };
  }

  const simulatedAccount = input.live === true && RESERVED_LOGIN_RE.test(login);
  const u = simulatedAccount
    ? undefined
    : (
        await pool.query<{
          id: string; password_hash: string | null; active: boolean; mfa_required: boolean; roles: string[];
          password_must_change: boolean; temp_password_expires_at: Date | null; temp_password_used_at: Date | null;
        }>(
          "select id, password_hash, active, mfa_required, roles, password_must_change, temp_password_expires_at, temp_password_used_at from users where login = $1",
          [login],
        )
      ).rows[0];
  const passwordOk = await verifyPassword(input.password, u?.password_hash ?? (await getDummyHash()));

  const fail = async (reason: string, actorId: string | null): Promise<LoginResult> => {
    const out = await Promise.all(buckets.map((b) => recordFailure(pool, b, b === acctBucket ? ACCOUNT_POLICY : IP_POLICY, now)));
    await auditBestEffort({ action: "auth.login_failed", entity: "session", actorId, reason, after: { login_id: loginId, attempts: out[0]!.attempts } }, pool);
    return { status: "invalid" };
  };

  if (!u || !u.active || !u.password_hash || !passwordOk) return fail(simulatedAccount ? "Akun simulasi ditolak di mode live" : "Kredensial tidak valid", u?.id ?? null);

  const userId = u.id;
  const tempDead = async (used: boolean): Promise<LoginResult> => {
    const reason = used ? "Sandi sementara sudah dipakai" : "Sandi sementara kedaluwarsa";
    await auditBestEffort({ action: "auth.login_failed", entity: "session", actorId: userId, reason, after: { login_id: loginId } }, pool);
    return { status: "temp_dead", used };
  };
  if (u.password_must_change) {
    if (u.temp_password_expires_at! <= now) return tempDead(false);
    if (u.temp_password_used_at) return tempDead(true);
  }

  // Pemilik selalu wajib MFA, apa pun isi users.mfa_required.
  const wajibMfa = u.mfa_required || u.roles.includes("owner");
  const mfa = await mfaStatus(pool, u.id);
  let mfaVerifiedAt: Date | null = null;
  // Kode yang tetap dikirim selalu diperiksa; perangkat tepercaya hanya menggantikan kode yang tidak diisi.
  const viaDevice = wajibMfa && mfa.enrolled && !input.code?.trim() && !!input.deviceToken && (await hasTrustedDevice(pool, u.id, input.deviceToken, now));
  if (wajibMfa && mfa.enrolled && !viaDevice) {
    if (!input.code?.trim()) return { status: "mfa_required" };
    const wait2 = await retryAfterSec(pool, [`mfa:${u.id}`], now);
    if (wait2 > 0) return { status: "blocked", retryAfterSec: wait2 };
    if (!(await verifyMfa(pool, input.mfaKey, u.id, MFA_PROOF(input.code), now.getTime()))) {
      await recordFailure(pool, `mfa:${u.id}`, MFA_POLICY, now);
      return fail("Kode MFA tidak valid", u.id);
    }
    await clearBucket(pool, `mfa:${u.id}`);
    mfaVerifiedAt = now;
  }

  const access = await loadAccess(pool, u.id);
  if (access.length === 0) {
    await auditBestEffort({ action: "auth.login_failed", entity: "session", actorId: u.id, reason: "Tidak ada akses toko" }, pool);
    return { status: "no_access" };
  }
  const store = access[0]!;

  const created = await withTx(async (tx) => {
    // Baris pengguna dikunci dan hash dicocokkan lagi: sandi yang diganti di tengah login tidak boleh berbuah sesi (R-49).
    // Sandi sementara sekali pakai: klaim bersyarat, supaya dua permintaan tidak sama-sama mendapat sesi.
    const sah = u.password_must_change
      ? await tx.query("update users set temp_password_used_at = $2 where id = $1 and temp_password_used_at is null and password_hash = $3", [u.id, now, u.password_hash])
      : await tx.query("select 1 from users where id = $1 and password_hash = $2 and active for share", [u.id, u.password_hash]);
    if (sah.rowCount !== 1) return null;
    // Klaim di dalam transaksi: perangkat yang baru saja dicabut tidak boleh berbuah sesi.
    const trustedDeviceId = viaDevice ? await useTrustedDevice(tx, u.id, input.deviceToken!, now) : null;
    if (viaDevice && !trustedDeviceId) return "perangkat_dicabut" as const;
    // Rotasi: sesi lama (bila ada) dicabut, id sesi baru selalu dibuat.
    if (input.previousSessionId) await revokeSession(tx, input.previousSessionId, "rotated", now);
    const s = await createSession(tx, { userId: u.id, storeUuid: store.storeUuid, ipHash, uaHash, mfaVerifiedAt, trustedDeviceId, now });
    await audit(tx, {
      action: "auth.login",
      entity: "session",
      entityId: s.id,
      storeUuid: store.storeUuid,
      actorId: u.id,
      after: { mfa: mfaVerifiedAt ? "verified" : trustedDeviceId ? "trusted_device" : "none", ip_id: ipHash?.slice(0, 12) ?? null },
    });
    const event = { entity: "session", entityId: s.id, storeUuid: store.storeUuid, actorId: u.id };
    if (trustedDeviceId) await audit(tx, { ...event, action: "mfa.skipped_trusted_device", after: { device_id: trustedDeviceId } });
    let deviceToken: string | null = null;
    if (input.remember && mfaVerifiedAt) {
      const d = await createTrustedDevice(tx, { userId: u.id, userAgent: input.userAgent, now });
      deviceToken = d.token;
      await audit(tx, { ...event, action: "mfa.trusted_device_added", after: { device_id: d.id } });
    }
    return { ...s, deviceToken };
  }, pool);
  if (created === "perangkat_dicabut") return { status: "mfa_required" };
  if (!created) return u.password_must_change ? tempDead(true) : fail("Sandi diganti saat login berjalan", u.id);
  await clearBucket(pool, acctBucket);
  return {
    status: "ok",
    sessionId: created.id,
    expiresAt: created.expiresAt,
    userId: u.id,
    role: store.roles[0]!,
    storeCode: store.code,
    mfaEnrollRequired: wajibMfa && !mfa.enrolled,
    passwordChangeRequired: u.password_must_change,
    deviceToken: created.deviceToken,
  };
}
