import { z } from "zod";
import { audit } from "@/server/audit";
import { errorJson, json, requireSession } from "@/server/auth";
import { checkMutation } from "@/server/auth-http";
import { getPool } from "@/server/db/pool";
import { withTx } from "@/server/db/tx";
import { getEnv } from "@/server/env";
import { revokeTrustedDevices } from "@/server/trusted-device";

const body = z.object({ id: z.uuid().optional(), all: z.literal(true).optional() }).refine((b) => !b.id !== !b.all);
const notDemo = () => errorJson(404, "NOT_AVAILABLE", "Tidak ada perangkat tepercaya pada mode demo.");

/** Cabut satu ({ id }) atau semua ({ all: true }) perangkat sendiri. Tanpa kode: mencabut hanya mengurangi akses. */
export async function POST(req: Request) {
  const bad = checkMutation(req);
  if (bad) return bad;
  const a = await requireSession(req);
  if (!a.ok) return a.response;
  if (getEnv().mode === "demo") return notDemo();
  const { ctx } = a;
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return errorJson(422, "INVALID_BODY", "Isi tidak valid.");
  const n = await withTx(async (tx) => {
    const count = await revokeTrustedDevices(tx, ctx.user.id, parsed.data.id ?? null);
    await audit(tx, { action: "mfa.trusted_device_revoked", entity: "user", entityId: ctx.user.id, storeUuid: ctx.storeUuid, actorId: ctx.user.id, after: { revoked: count, all: parsed.data.all === true } });
    return count;
  }, getPool());
  return json({ ok: true, revoked: n });
}
