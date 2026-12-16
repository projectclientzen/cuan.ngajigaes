import { body } from "@/server/crm/common";
import { optOutContact, optOutSchema } from "@/server/crm/contacts";
import { crmRoute } from "@/server/crm/route";

export const POST = crmRoute("crm.write", async (ctx, req, p) => optOutContact(ctx, p.id!, await body(req, optOutSchema)), { mutation: true });
