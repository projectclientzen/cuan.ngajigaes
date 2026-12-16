import { getContact } from "@/server/crm/contacts";
import { crmRoute } from "@/server/crm/route";

export const GET = crmRoute("contacts.read", (ctx, _req, p) => getContact(ctx, p.id!));
