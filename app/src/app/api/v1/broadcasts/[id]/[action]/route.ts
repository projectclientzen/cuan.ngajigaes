import { requirePermission } from "@/server/auth";
import { checkMutation } from "@/server/auth-http";
import { body, CrmError, handle } from "@/server/crm/common";
import { ACTION_PERM, action, actionBodies, type BroadcastAction } from "@/server/woowa/api";

// Pratinjau: broadcasts.write. Setuju, jadwal dan lanjut: broadcasts.approve (pemilik, MFA segar di test/live).
// Jeda dan batal: broadcasts.control. CS tidak memiliki izin setuju atau jadwal.
export async function POST(req: Request, ctx: { params: Promise<{ id: string; action: string }> }): Promise<Response> {
  const { id, action: name } = await ctx.params;
  if (!(name in actionBodies)) return handle(async () => { throw new CrmError(404, "NOT_FOUND", "Aksi tidak dikenal."); });
  const act = name as BroadcastAction;
  const a = await requirePermission(ACTION_PERM[act], req);
  if (!a.ok) return a.response;
  const bad = checkMutation(req);
  if (bad) return bad;
  return handle(async () => action(a.ctx, id, act, await body(req, actionBodies[act])));
}
