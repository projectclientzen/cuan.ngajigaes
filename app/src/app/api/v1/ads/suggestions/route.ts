import { json, requirePermission } from "@/server/auth";
import { buildSuggestions } from "@/server/saran";

/** Saran iklan menurut PRD 17. Hanya usulan: tidak ada perubahan di platform iklan. */
export async function GET(req: Request) {
  const a = await requirePermission("ads.read", req);
  if (!a.ok) return a.response;
  return json(await buildSuggestions(a.ctx));
}
