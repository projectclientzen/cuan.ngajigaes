import { requirePermission } from "@/server/auth";
import { approveImport } from "@/server/meta/imports-http";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const a = await requirePermission("settings.write", req);
  if (!a.ok) return a.response;
  return approveImport(a.ctx, (await params).id);
}
