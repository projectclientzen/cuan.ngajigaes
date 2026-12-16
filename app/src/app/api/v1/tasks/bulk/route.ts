import { body } from "@/server/crm/common";
import { crmRoute } from "@/server/crm/route";
import { bulkAssign, bulkSchema } from "@/server/crm/tasks";

export const POST = crmRoute("crm.write", async (ctx, req) => bulkAssign(ctx, await body(req, bulkSchema)), { mutation: true });
