import { json, requirePermission } from "@/server/auth";
import { checkMutation } from "@/server/auth-http";
import { buildRetentionView, putRetention } from "@/server/privacy/api";

/** Masa simpan per jenis data, nilai usulan dan batas bawah. `?preview=1` menghitung baris yang akan terkena (dry-run). */
export async function GET(req: Request) {
  const a = await requirePermission("settings.read", req);
  if (!a.ok) return a.response;
  return json(await buildRetentionView(a.ctx, new URL(req.url).searchParams.get("preview") === "1"));
}

/** Simpan masa simpan = keputusan pemilik (B4). privacy.manage butuh MFA segar di test/live. */
export async function PUT(req: Request) {
  const bad = checkMutation(req);
  if (bad) return bad;
  const a = await requirePermission("privacy.manage", req);
  if (!a.ok) return a.response;
  return putRetention(a.ctx, req);
}
