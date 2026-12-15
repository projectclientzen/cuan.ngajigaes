import { json, requireSession } from "@/server/auth";
import { buildMe } from "@/server/me";

export async function GET() {
  const a = await requireSession();
  if (!a.ok) return a.response;
  return json(await buildMe(a.ctx));
}
