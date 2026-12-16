import { requirePermission } from "@/server/auth";
import { listImports, postCsvImport } from "@/server/meta/imports-http";

export async function POST(req: Request) {
  const a = await requirePermission("decisions.write", req);
  if (!a.ok) return a.response;
  return postCsvImport(a.ctx, req);
}

export async function GET(req: Request) {
  const a = await requirePermission("ads.read", req);
  if (!a.ok) return a.response;
  return listImports(a.ctx);
}
