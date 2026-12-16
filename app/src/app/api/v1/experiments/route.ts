import { requirePermission } from "@/server/auth";
import { getExperiments, postExperiment } from "@/server/produk/experiments";

export async function GET(req: Request) {
  const a = await requirePermission("experiments.read", req);
  if (!a.ok) return a.response;
  return getExperiments(a.ctx, new URL(req.url));
}

export async function POST(req: Request) {
  const a = await requirePermission("experiments.write", req);
  if (!a.ok) return a.response;
  return postExperiment(a.ctx, req);
}
