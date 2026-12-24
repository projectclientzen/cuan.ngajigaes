// Perangkat tepercaya: melewati kode authenticator saat masuk, tidak pernah memenuhi MFA segar.
// Pencabutan saat ganti sandi, reset MFA dan penonaktifan ada di trigger migrasi 1230.
import { createHash, randomBytes } from "node:crypto";
import type { Queryable } from "./db/tx";

export const DEVICE_COOKIE = "__Host-ng_device";
export const DEVICE_TTL_SEC = 30 * 24 * 60 * 60;

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export const deviceCookie = (token: string): string => `${DEVICE_COOKIE}=${token}; Path=/; Max-Age=${DEVICE_TTL_SEC}; HttpOnly; Secure; SameSite=Lax`;

export function readDeviceToken(req: Request): string | null {
  const found = req.headers
    .get("cookie")
    ?.split(";")
    .map((c) => c.trim())
    .find((c) => c.startsWith(`${DEVICE_COOKIE}=`));
  const token = found?.slice(DEVICE_COOKIE.length + 1);
  return token && /^[A-Za-z0-9_-]{43}$/.test(token) ? token : null;
}

/** "Chrome · Windows". Cukup untuk mengenali perangkat sendiri tanpa menyimpan user-agent mentah. */
export function deviceLabel(userAgent: string | null): string {
  const ua = userAgent ?? "";
  const browser = /Edg(e|A|iOS)?\//.test(ua) ? "Edge" : /OPR\//.test(ua) ? "Opera" : /Firefox\/|FxiOS\//.test(ua) ? "Firefox" : /Chrome\/|CriOS\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Browser lain";
  const os = /Android/.test(ua) ? "Android" : /iPhone|iPad|iPod/.test(ua) ? "iOS" : /Windows/.test(ua) ? "Windows" : /Mac OS X/.test(ua) ? "macOS" : /Linux/.test(ua) ? "Linux" : "perangkat lain";
  return `${browser} · ${os}`;
}

export async function createTrustedDevice(q: Queryable, p: { userId: string; userAgent: string | null; now: Date }): Promise<{ id: string; token: string }> {
  const token = randomBytes(32).toString("base64url");
  const r = await q.query<{ id: string }>(
    "insert into trusted_devices (user_id, token_hash, label, created_at, expires_at) values ($1, $2, $3, $4, $5) returning id",
    [p.userId, hashToken(token), deviceLabel(p.userAgent), p.now, new Date(p.now.getTime() + DEVICE_TTL_SEC * 1000)],
  );
  return { id: r.rows[0]!.id, token };
}

const VALID = "user_id = $1 and token_hash = $2 and revoked_at is null and expires_at > $3";

export async function hasTrustedDevice(q: Queryable, userId: string, token: string, now: Date): Promise<boolean> {
  return (await q.query(`select 1 from trusted_devices where ${VALID}`, [userId, hashToken(token), now])).rowCount === 1;
}

/** Pakai perangkat untuk satu login; null bila tidak sah. expires_at tidak diperpanjang. */
export async function useTrustedDevice(q: Queryable, userId: string, token: string, now: Date): Promise<string | null> {
  const r = await q.query<{ id: string }>(`update trusted_devices set last_used_at = $3 where ${VALID} returning id`, [userId, hashToken(token), now]);
  return r.rows[0]?.id ?? null;
}

export interface TrustedDevice {
  id: string;
  label: string;
  last_used_at: string | null;
  created_at: string;
  expires_at: string;
  /** Perangkat milik cookie permintaan ini. */
  current: boolean;
}

export async function listTrustedDevices(q: Queryable, userId: string, token: string | null, now = new Date()): Promise<TrustedDevice[]> {
  const r = await q.query<{ id: string; label: string; token_hash: string; last_used_at: Date | null; created_at: Date; expires_at: Date }>(
    "select id, label, token_hash, last_used_at, created_at, expires_at from trusted_devices where user_id = $1 and revoked_at is null and expires_at > $2 order by created_at desc",
    [userId, now],
  );
  const mine = token ? hashToken(token) : null;
  return r.rows.map((d) => ({
    id: d.id,
    label: d.label,
    last_used_at: d.last_used_at?.toISOString() ?? null,
    created_at: d.created_at.toISOString(),
    expires_at: d.expires_at.toISOString(),
    current: d.token_hash === mine,
  }));
}

/** Cabut satu (id) atau semua perangkat milik pengguna itu sendiri. */
export async function revokeTrustedDevices(q: Queryable, userId: string, id: string | null, now = new Date()): Promise<number> {
  const r = await q.query("update trusted_devices set revoked_at = $3 where user_id = $1 and revoked_at is null and ($2::uuid is null or id = $2::uuid)", [userId, id, now]);
  return r.rowCount ?? 0;
}
