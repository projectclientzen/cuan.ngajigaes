import { crmRoute } from "@/server/crm/route";
import { options } from "@/server/woowa/api";

export const GET = crmRoute("broadcasts.read", (ctx) => options(ctx));
