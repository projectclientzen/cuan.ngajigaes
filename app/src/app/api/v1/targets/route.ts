import { requirePermission } from "@/server/auth";
import { getTargets, postTarget } from "@/server/targets";

export async function GET(req?: Request) {
  const a = await requirePermission("targets.read", req);
  if (!a.ok) return a.response;
  return getTargets(a.ctx, req);
}

/** Buat rencana pertama untuk satu bulan (body: month + isi target). */
export async function POST(req: Request) {
  const a = await requirePermission("targets.write", req);
  if (!a.ok) return a.response;
  return postTarget(a.ctx, req);
}
