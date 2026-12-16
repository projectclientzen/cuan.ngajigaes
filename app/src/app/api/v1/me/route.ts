import { json, requireSession } from "@/server/auth";
import { buildMe } from "@/server/me";

export async function GET(req?: Request) {
  const a = await requireSession(req);
  if (!a.ok) return a.response;
  return json(await buildMe(a.ctx));
}
