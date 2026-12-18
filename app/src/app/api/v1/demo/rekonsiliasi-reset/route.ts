import { errorJson, json, requirePermission } from "@/server/auth";
import { getEnv } from "@/server/env";
import { resetReconDemo } from "@/server/meta/rekonsiliasi";

/** Kosongkan rekonsiliasi Meta demo (hanya mode demo; dipakai tes dan demo ulang). */
export async function POST(req: Request) {
  if (getEnv().mode !== "demo") return errorJson(404, "NOT_FOUND", "Tidak ditemukan.");
  const a = await requirePermission("demo.control", req);
  if (!a.ok) return a.response;
  await resetReconDemo(a.ctx.storeId);
  return json({ ok: true });
}
