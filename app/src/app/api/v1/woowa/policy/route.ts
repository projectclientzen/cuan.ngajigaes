import { body } from "@/server/crm/common";
import { crmRoute } from "@/server/crm/route";
import { getPolicy, policySchema, putPolicy } from "@/server/woowa/api";

export const GET = crmRoute("settings.read", (ctx) => getPolicy(ctx));
export const PUT = crmRoute("settings.write", async (ctx, req) => putPolicy(ctx, await body(req, policySchema)), { mutation: true });
