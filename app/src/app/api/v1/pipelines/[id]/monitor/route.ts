import { query } from "@/server/crm/common";
import { monitorPipeline, monitorSchema } from "@/server/crm/pipelines";
import { crmRoute } from "@/server/crm/route";

export const GET = crmRoute("pipelines.read", (ctx, req, p) => monitorPipeline(ctx, p.id!, query(req, monitorSchema)));
