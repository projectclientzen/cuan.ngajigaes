import { body } from "@/server/crm/common";
import { importTags, tagImportSchema } from "@/server/crm/contacts";
import { crmRoute } from "@/server/crm/route";

export const POST = crmRoute("crm.write", async (ctx, req) => importTags(ctx, await body(req, tagImportSchema)), { mutation: true });
