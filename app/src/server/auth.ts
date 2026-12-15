import { demoUserById, type DemoUser } from "@/demo/users";
import { can, type Permission, type Role } from "@/domain/permissions";
import type { ApiError } from "@/types/api";
import { getSession } from "./session";

export function json(data: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("Cache-Control", "private, no-store");
  return Response.json(data, { ...init, headers });
}

export function errorJson(status: number, code: string, message: string): Response {
  const body: ApiError = { error: { code, message } };
  return json(body, { status });
}

export interface AuthContext {
  user: DemoUser;
  role: Role;
  storeId: string;
  simulation: boolean;
}

export type Auth = { ok: true; ctx: AuthContext } | { ok: false; response: Response };

/** Baca sesi untuk Server Component; null bila belum masuk. */
export async function currentContext(): Promise<AuthContext | null> {
  const s = await getSession();
  const user = s.userId ? demoUserById(s.userId) : undefined;
  if (!user || s.role !== user.role || !s.storeId) return null;
  return { user, role: user.role, storeId: s.storeId, simulation: s.simulation === true };
}

export async function requireSession(): Promise<Auth> {
  const ctx = await currentContext();
  if (!ctx) return { ok: false, response: errorJson(401, "UNAUTHENTICATED", "Sesi tidak ditemukan atau sudah berakhir.") };
  return { ok: true, ctx };
}

/** 403 tanpa membocorkan data atau alasan rinci. */
export async function requirePermission(perm: Permission): Promise<Auth> {
  const a = await requireSession();
  if (!a.ok) return a;
  if (!can(a.ctx.role, perm)) return { ok: false, response: errorJson(403, "FORBIDDEN", "Anda tidak memiliki akses ke data ini.") };
  return a;
}
