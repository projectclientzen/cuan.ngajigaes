import { errorJson, requirePermission } from "@/server/auth";
import { postMetaStale } from "@/server/demo-control";
import { getEnv } from "@/server/env";

export async function POST(req: Request) {
  // Kontrol skenario hanya ada di demo/test; di live rutenya tidak ada.
  if (getEnv().mode === "live") return errorJson(404, "NOT_FOUND", "Tidak ditemukan.");
  const a = await requirePermission("demo.control", req);
  if (!a.ok) return a.response;
  return postMetaStale(a.ctx, req);
}
