import { body, query } from "@/server/crm/common";
import { crmRoute } from "@/server/crm/route";
import { createTask, listTasks, taskCreateSchema, taskListSchema } from "@/server/crm/tasks";

export const GET = crmRoute("contacts.read", (ctx, req) => listTasks(ctx, query(req, taskListSchema)));
export const POST = crmRoute("crm.write", async (ctx, req) => createTask(ctx, await body(req, taskCreateSchema)), { mutation: true });
