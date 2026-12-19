import { cookies } from "next/headers";
import { getIronSession, type SessionOptions } from "iron-session";
import type { Role } from "@/domain/permissions";
import { getEnv } from "./env";

/**
 * Cookie bersegel (iron-session). Test/live: hanya `sid` (id auth_sessions); semua keputusan dibaca dari DB.
 * Demo: userId/role/storeId/simulation (akun simulasi tanpa DB).
 */
export interface SessionData {
  sid?: string;
  userId?: string;
  role?: Role;
  storeId?: string;
  simulation?: boolean;
}

/**
 * Opsi cookie sesi. Di live: Secure selalu menyala dan nama berawalan `__Host-` (browser menolak cookie itu bila tidak Secure,
 * ber-Domain atau bukan path /), HttpOnly dan SameSite=Lax di semua mode. Demo/test mengikuti NODE_ENV agar bisa jalan di http lokal.
 */
export function sessionOptions(env: { mode: string; sessionSecret: string }, nodeEnv: string | undefined = process.env.NODE_ENV): SessionOptions {
  const live = env.mode === "live";
  return {
    cookieName: live ? "__Host-ng_session" : "ng_session",
    password: env.sessionSecret,
    ttl: 60 * 60 * 12,
    cookieOptions: { httpOnly: true, sameSite: "lax", secure: live || nodeEnv === "production", path: "/" },
  };
}

export async function getSession() {
  return getIronSession<SessionData>(await cookies(), sessionOptions(getEnv()));
}
