import { requirePermission } from "@/server/auth";
import { exportCsv } from "@/server/exports";

export async function POST(req: Request) {
  const a = await requirePermission("export.create", req);
  if (!a.ok) return a.response;
  return exportCsv(a.ctx, req);
}
