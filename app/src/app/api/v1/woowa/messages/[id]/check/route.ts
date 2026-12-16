import { crmRoute } from "@/server/crm/route";
import { checkMessage } from "@/server/woowa/api";

export const POST = crmRoute("broadcasts.control", (ctx, _req, p) => checkMessage(ctx, p.id!), { mutation: true });
