import { isRole, ROLES, type Role } from "@/domain/permissions";
import type { Queryable } from "./db/tx";

/** Kedaluwarsa menganggur: sesi tanpa permintaan selama ini berakhir. */
export const SESSION_IDLE_SEC = 3 * 60 * 60;
/** Kedaluwarsa absolut sejak masuk, apa pun aktivitasnya. Sama dengan umur cookie. */
export const SESSION_ABSOLUTE_SEC = 12 * 60 * 60;
/** last_seen_at hanya ditulis bila lebih tua dari ini, supaya tiap permintaan tidak menulis ke DB. */
const TOUCH_EVERY_SEC = 60;

export type RevokeReason = "logout" | "rotated" | "revoked_all" | "revoked_admin" | "user_inactive" | "store_revoked" | "password_changed" | "temp_password_expired";

export interface StoreAccessRow {
  storeUuid: string;
  code: string;
  name: string;
  scope: "store" | "product" | "assigned";
  productId: string | null;
  /** Peran di toko ini: irisan access_grants.roles dan users.roles, urut seperti users.roles (pertama = utama). */
  roles: Role[];
}

export interface SessionUser {
  id: string;
  login: string;
  name: string;
  initials: string;
  roles: Role[];
  mfaRequired: boolean;
  /** Masuk dengan sandi sementara: sesi dibatasi sampai sandi diganti. */
  mustChangePassword: boolean;
}

export interface AuthOpts {
  /** false = pemeriksaan latar (mis. SSE): bukan aktivitas pengguna, jadi batas menganggur tidak diperpanjang. */
  touch?: boolean;
  /** true hanya pada rute ganti sandi dan MFA: tetap melayani sesi yang wajib ganti sandi. */
  gantiSandi?: boolean;
  /** true hanya pada rute MFA: tetap melayani pemilik yang belum lolos kode authenticator. */
  alurMfa?: boolean;
}

export interface ResolvedSession {
  sessionId: string;
  user: SessionUser;
  storeUuid: string | null;
  mfaVerifiedAt: Date | null;
  /** Masuk lewat perangkat tepercaya: bukan verifikasi MFA, hanya membuka gerbang pemilik. */
  viaTrustedDevice: boolean;
  expiresAt: Date;
}

export async function createSession(
  q: Queryable,
  p: { userId: string; storeUuid: string | null; ipHash: string | null; uaHash: string | null; mfaVerifiedAt: Date | null; trustedDeviceId?: string | null; now: Date },
): Promise<{ id: string; expiresAt: Date }> {
  const expiresAt = new Date(p.now.getTime() + SESSION_ABSOLUTE_SEC * 1000);
  const r = await q.query<{ id: string }>(
    `insert into auth_sessions (user_id, store_id, created_at, last_seen_at, expires_at, mfa_verified_at, ip_hash, user_agent_hash, trusted_device_id)
     values ($1, $2, $3, $3, $4, $5, $6, $7, $8) returning id`,
    [p.userId, p.storeUuid, p.now, expiresAt, p.mfaVerifiedAt, p.ipHash, p.uaHash, p.trustedDeviceId ?? null],
  );
  return { id: r.rows[0]!.id, expiresAt };
}

export async function revokeSession(q: Queryable, id: string, reason: RevokeReason, now = new Date()): Promise<boolean> {
  const r = await q.query("update auth_sessions set revoked_at = $2, revoked_reason = $3 where id = $1 and revoked_at is null", [id, now, reason]);
  return r.rowCount === 1;
}

/** Cabut semua sesi aktif pengguna (opsional kecuali satu). Mengembalikan jumlah sesi yang dicabut. */
export async function revokeAllSessions(q: Queryable, userId: string, reason: RevokeReason, opts: { exceptId?: string; now?: Date } = {}): Promise<number> {
  const r = await q.query(
    `update auth_sessions set revoked_at = $2, revoked_reason = $3
      where user_id = $1 and revoked_at is null and ($4::uuid is null or id <> $4::uuid)`,
    [userId, opts.now ?? new Date(), reason, opts.exceptId ?? null],
  );
  return r.rowCount ?? 0;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID_RE.test(v);

/** Semua hak akses pengguna pada toko aktif. Toko yang dibuat paling awal menjadi toko default saat login. */
export async function loadAccess(q: Queryable, userId: string): Promise<StoreAccessRow[]> {
  const r = await q.query<{ store_id: string; code: string; name: string; scope: StoreAccessRow["scope"]; product_id: string | null; roles: string[] }>(
    `select g.store_id, st.code, st.name, g.scope, g.product_id, held.roles
       from access_grants g join stores st on st.id = g.store_id join users u on u.id = g.user_id
      cross join lateral (select array(select x from unnest(u.roles) with ordinality t(x, i) where x = any(g.roles) order by i) as roles) held
      where g.user_id = $1 and st.status = 'active' and cardinality(held.roles) > 0
      order by st.created_at, st.code, g.scope, g.product_id nulls first`,
    [userId],
  );
  return r.rows.map((x) => ({ storeUuid: x.store_id, code: x.code, name: x.name, scope: x.scope, productId: x.product_id, roles: x.roles.filter((v): v is Role => isRole(v)) }));
}

/**
 * Validasi sesi sisi server: tidak dicabut, belum lewat batas absolut maupun menganggur, pengguna masih aktif.
 * Peran akun dibaca di sini dan peran per toko di loadAccess, keduanya setiap permintaan, sehingga perubahan peran berlaku seketika.
 * Mengembalikan null untuk sesi yang tidak sah (pemanggil menghapus cookie).
 */
export async function resolveSession(q: Queryable, sid: string, now: Date = new Date(), opts: AuthOpts = {}): Promise<ResolvedSession | null> {
  if (!isUuid(sid)) return null;
  const idleCutoff = new Date(now.getTime() - SESSION_IDLE_SEC * 1000);
  const r = await q.query<{
    id: string; user_id: string; store_id: string | null; mfa_verified_at: Date | null; expires_at: Date; last_seen_at: Date; trusted_device_id: string | null;
    login: string; display_name: string; initials: string; roles: string[]; active: boolean; mfa_required: boolean;
    password_must_change: boolean; temp_password_expires_at: Date | null;
  }>(
    `select s.id, s.user_id, s.store_id, s.mfa_verified_at, s.expires_at, s.last_seen_at, s.trusted_device_id,
            u.login, u.display_name, u.initials, u.roles, u.active, u.mfa_required, u.password_must_change, u.temp_password_expires_at
       from auth_sessions s join users u on u.id = s.user_id
      where s.id = $1 and s.revoked_at is null and s.expires_at > $2 and s.last_seen_at > $3`,
    [sid, now, idleCutoff],
  );
  const s = r.rows[0];
  if (!s) return null;
  if (!s.active) {
    await revokeSession(q, s.id, "user_inactive", now);
    return null;
  }
  if (s.password_must_change && s.temp_password_expires_at! <= now) {
    await revokeSession(q, s.id, "temp_password_expired", now);
    return null;
  }
  const roles = s.roles.filter((x): x is Role => isRole(x));
  if (roles.length === 0 || !(ROLES as readonly string[]).includes(roles[0]!)) return null;
  if (opts.touch !== false && now.getTime() - s.last_seen_at.getTime() > TOUCH_EVERY_SEC * 1000) {
    await q.query("update auth_sessions set last_seen_at = $2 where id = $1", [s.id, now]);
  }
  return {
    sessionId: s.id,
    user: { id: s.user_id, login: s.login, name: s.display_name, initials: s.initials, roles, mfaRequired: s.mfa_required, mustChangePassword: s.password_must_change },
    storeUuid: s.store_id,
    mfaVerifiedAt: s.mfa_verified_at,
    viaTrustedDevice: s.trusted_device_id !== null,
    expiresAt: s.expires_at,
  };
}

export async function setSessionStore(q: Queryable, sid: string, storeUuid: string): Promise<void> {
  await q.query("update auth_sessions set store_id = $2 where id = $1 and revoked_at is null", [sid, storeUuid]);
}

export async function markMfaVerified(q: Queryable, sid: string, now: Date = new Date()): Promise<void> {
  await q.query("update auth_sessions set mfa_verified_at = $2 where id = $1 and revoked_at is null", [sid, now]);
}
