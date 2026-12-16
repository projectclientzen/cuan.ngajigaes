import { crmRoute } from "@/server/crm/route";
import { status } from "@/server/woowa/api";

export const GET = crmRoute("broadcasts.read", (ctx) => status(ctx));
