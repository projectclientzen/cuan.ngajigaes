import { body } from "@/server/crm/common";
import { crmRoute } from "@/server/crm/route";
import { patchTask, taskPatchSchema } from "@/server/crm/tasks";

export const PATCH = crmRoute("crm.write", async (ctx, req, p) => patchTask(ctx, p.id!, await body(req, taskPatchSchema)), { mutation: true });
