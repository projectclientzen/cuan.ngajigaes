import { cookies } from "next/headers";
import { getIronSession, type SessionOptions } from "iron-session";
import type { Role } from "@/domain/permissions";
import { getEnv } from "./env";

export interface SessionData {
  userId?: string;
  role?: Role;
  storeId?: string;
  simulation?: boolean;
}

function options(): SessionOptions {
  return {
    cookieName: "ng_session",
    password: getEnv().sessionSecret,
    ttl: 60 * 60 * 12,
    cookieOptions: { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/" },
  };
}

export async function getSession() {
  return getIronSession<SessionData>(await cookies(), options());
}
