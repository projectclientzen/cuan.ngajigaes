import { body } from "@/server/crm/common";
import { createPipeline, createSchema, listPipelines } from "@/server/crm/pipelines";
import { crmRoute } from "@/server/crm/route";

export const GET = crmRoute("pipelines.read", (ctx) => listPipelines(ctx));
export const POST = crmRoute("pipelines.edit", async (ctx, req) => createPipeline(ctx, await body(req, createSchema)), { mutation: true });
