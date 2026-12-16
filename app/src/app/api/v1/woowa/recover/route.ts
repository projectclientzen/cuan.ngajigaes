import { body } from "@/server/crm/common";
import { crmRoute } from "@/server/crm/route";
import { recoverSchema, recoverSending } from "@/server/woowa/api";

export const POST = crmRoute("broadcasts.approve", async (ctx, req) => recoverSending(ctx, await body(req, recoverSchema)), { mutation: true });
