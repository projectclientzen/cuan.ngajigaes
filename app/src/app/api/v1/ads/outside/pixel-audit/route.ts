import { errorJson, json, requirePermission } from "@/server/auth";
import { checkMutation } from "@/server/auth-http";
import { getEnv } from "@/server/env";
import { periksaPixelSekarang } from "@/server/scalev/pixel-audit";

/** "Periksa sekarang" audit pixel Scalev untuk toko sesi (hanya membaca Scalev). Pemilik saja. */
export async function POST(req: Request) {
  const bad = checkMutation(req);
  if (bad) return bad;
  const a = await requirePermission("settings.write", req);
  if (!a.ok) return a.response;
  const r = await periksaPixelSekarang(a.ctx, getEnv());
  return r.ok ? json(r.audit) : errorJson(r.status, r.code, r.message);
}
