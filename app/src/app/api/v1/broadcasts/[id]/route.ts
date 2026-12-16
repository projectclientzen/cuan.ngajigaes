import { body } from "@/server/crm/common";
import { crmRoute } from "@/server/crm/route";
import { detail, update, updateSchema } from "@/server/woowa/api";

export const GET = crmRoute("broadcasts.read", (ctx, _req, p) => detail(ctx, p.id!));
export const PATCH = crmRoute("broadcasts.write", async (ctx, req, p) => update(ctx, p.id!, await body(req, updateSchema)), { mutation: true });
