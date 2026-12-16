import { z } from "zod";
import { body } from "@/server/crm/common";
import { getPipeline, renamePipeline } from "@/server/crm/pipelines";
import { crmRoute } from "@/server/crm/route";

export const GET = crmRoute("pipelines.read", (ctx, _req, p) => getPipeline(ctx, p.id!));
export const PATCH = crmRoute("pipelines.edit", async (ctx, req, p) => renamePipeline(ctx, p.id!, (await body(req, z.object({ name: z.string() }))).name), { mutation: true });
