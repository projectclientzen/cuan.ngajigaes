import { crmRoute } from "@/server/crm/route";
import { unresolved } from "@/server/woowa/api";

export const GET = crmRoute("broadcasts.read", (ctx) => unresolved(ctx));
