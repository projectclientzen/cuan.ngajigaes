import { crmOptions } from "@/server/crm/pipelines";
import { crmRoute } from "@/server/crm/route";

export const GET = crmRoute("pipelines.read", (ctx) => crmOptions(ctx));
