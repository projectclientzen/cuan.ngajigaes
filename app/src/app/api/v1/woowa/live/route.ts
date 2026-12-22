import { body } from "@/server/crm/common";
import { crmRoute } from "@/server/crm/route";
import { liveStatus, putSwitch } from "@/server/woowa/api";
import { switchSchema } from "@/server/woowa/live-switch";

export const GET = crmRoute("overview.read", (ctx) => liveStatus(ctx));
export const PUT = crmRoute("settings.write", async (ctx, req) => putSwitch(ctx, await body(req, switchSchema)), { mutation: true });
