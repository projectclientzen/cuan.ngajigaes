import { body } from "@/server/crm/common";
import { setTag, tagSchema } from "@/server/crm/contacts";
import { crmRoute } from "@/server/crm/route";

export const POST = crmRoute("crm.write", async (ctx, req, p) => setTag(ctx, p.id!, (await body(req, tagSchema)).name, "add"), { mutation: true });
export const DELETE = crmRoute("crm.write", async (ctx, req, p) => setTag(ctx, p.id!, (await body(req, tagSchema)).name, "remove"), { mutation: true });
