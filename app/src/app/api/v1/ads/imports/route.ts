import { requirePermission } from "@/server/auth";
import { postCsvImport } from "@/server/meta/imports-http";

export async function POST(req: Request) {
  const a = await requirePermission("decisions.write", req);
  if (!a.ok) return a.response;
  return postCsvImport(a.ctx, req);
}
