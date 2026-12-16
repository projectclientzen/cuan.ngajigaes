import { z } from "zod";
import { demoUserByRole, simStoreFor } from "@/demo/users";
import { ROLES } from "@/domain/permissions";
import { errorJson, json } from "@/server/auth";
import { getEnv } from "@/server/env";
import { getSession } from "@/server/session";

const body = z.object({ role: z.enum(ROLES) });

// P2 (pekerjaan lanjutan): rate-limit login dan autentikasi nyata untuk mode live.
export async function POST(req: Request) {
  const env = getEnv();
  if (env.mode === "live") return errorJson(404, "NOT_FOUND", "Tidak tersedia.");
  if (!req.headers.get("content-type")?.includes("application/json")) {
    return errorJson(415, "UNSUPPORTED_MEDIA_TYPE", "Gunakan application/json.");
  }
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return errorJson(422, "INVALID_BODY", "Peran tidak valid.");

  const user = demoUserByRole(parsed.data.role);
  const s = await getSession();
  s.userId = user.id;
  s.role = user.role;
  s.storeId = simStoreFor(env.mode).id;
  s.simulation = true;
  await s.save();
  return json({ ok: true, role: user.role });
}

export async function DELETE() {
  const s = await getSession();
  s.destroy();
  return json({ ok: true });
}
