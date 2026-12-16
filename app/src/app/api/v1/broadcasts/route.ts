import { body } from "@/server/crm/common";
import { crmRoute } from "@/server/crm/route";
import { create, createSchema, listAll } from "@/server/woowa/api";

export const GET = crmRoute("broadcasts.read", (ctx) => listAll(ctx));
export const POST = crmRoute("broadcasts.write", async (ctx, req) => create(ctx, await body(req, createSchema)), { mutation: true });
