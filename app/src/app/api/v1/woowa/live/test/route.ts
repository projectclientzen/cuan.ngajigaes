import { body } from "@/server/crm/common";
import { crmRoute } from "@/server/crm/route";
import { testSwitch } from "@/server/woowa/api";
import { testSchema } from "@/server/woowa/live-switch";

export const POST = crmRoute("settings.write", async (ctx, req) => testSwitch(ctx, await body(req, testSchema)), { mutation: true });
