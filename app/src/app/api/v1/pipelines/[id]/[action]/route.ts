import type { Permission } from "@/domain/permissions";
import { requirePermission } from "@/server/auth";
import { checkMutation } from "@/server/auth-http";
import { body, CrmError, handle } from "@/server/crm/common";
import {
  actionSchema, activatePipeline, cancelPipeline, newDraft, pausePipeline, resumePipeline, rollbackPipeline, simulatePipeline, validatePipeline,
} from "@/server/crm/pipelines";

// Validasi dan simulasi bersifat baca/murni (pipelines.read). Draf baru butuh pipelines.edit.
// Aktivasi, jeda, lanjut, batal dan kembalikan versi sensitif: pipelines.activate (MFA segar di test/live).
const PERM: Record<string, Permission> = {
  validate: "pipelines.read",
  simulate: "pipelines.read",
  "new-draft": "pipelines.edit",
  activate: "pipelines.activate",
  pause: "pipelines.activate",
  resume: "pipelines.activate",
  cancel: "pipelines.activate",
  rollback: "pipelines.activate",
};

export async function POST(req: Request, ctx: { params: Promise<{ id: string; action: string }> }): Promise<Response> {
  const { id, action } = await ctx.params;
  const perm = PERM[action];
  if (!perm) return handle(async () => { throw new CrmError(404, "NOT_FOUND", "Aksi tidak dikenal."); });
  const a = await requirePermission(perm, req);
  if (!a.ok) return a.response;
  const bad = checkMutation(req);
  if (bad) return bad;
  return handle(async () => {
    const c = a.ctx;
    const input = await body(req, actionSchema);
    switch (action) {
      case "validate": return validatePipeline(c, id, input);
      case "simulate": return simulatePipeline(c, id, input);
      case "new-draft": return newDraft(c, id);
      case "activate": return activatePipeline(c, id, input, req.headers.get("idempotency-key"));
      case "pause": return pausePipeline(c, id, input.reason);
      case "resume": return resumePipeline(c, id, input.reason);
      case "cancel": return cancelPipeline(c, id, input.reason);
      default: return rollbackPipeline(c, id, input.target_version, input.reason);
    }
  });
}
