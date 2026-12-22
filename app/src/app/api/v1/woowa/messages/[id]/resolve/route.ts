import { body } from "@/server/crm/common";
import { crmRoute } from "@/server/crm/route";
import { resolve, resolveSchema } from "@/server/woowa/api";

export const POST = crmRoute("broadcasts.approve", async (ctx, req, p) => resolve(ctx, p.id!, await body(req, resolveSchema)), { mutation: true });
