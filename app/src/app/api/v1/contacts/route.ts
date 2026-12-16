import { query } from "@/server/crm/common";
import { listContacts, listSchema } from "@/server/crm/contacts";
import { crmRoute } from "@/server/crm/route";

export const GET = crmRoute("contacts.read", (ctx, req) => listContacts(ctx, query(req, listSchema)));
