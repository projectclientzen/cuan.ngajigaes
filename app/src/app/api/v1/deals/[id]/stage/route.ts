import { body } from "@/server/crm/common";
import { crmRoute } from "@/server/crm/route";
import { moveDealStage, stageSchema } from "@/server/crm/tasks";

export const POST = crmRoute("crm.write", async (ctx, req, p) => moveDealStage(ctx, p.id!, await body(req, stageSchema)), { mutation: true });
