import { body } from "@/server/crm/common";
import { draftSchema, saveDraft } from "@/server/crm/pipelines";
import { crmRoute } from "@/server/crm/route";

export const PUT = crmRoute("pipelines.edit", async (ctx, req, p) => saveDraft(ctx, p.id!, await body(req, draftSchema)), { mutation: true });
