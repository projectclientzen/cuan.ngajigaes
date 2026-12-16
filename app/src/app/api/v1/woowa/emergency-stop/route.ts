import { body } from "@/server/crm/common";
import { crmRoute } from "@/server/crm/route";
import { stop, stopSchema } from "@/server/woowa/api";

// Henti darurat menurunkan risiko, jadi tidak menuntut MFA dan boleh dipakai CS.
export const POST = crmRoute("broadcasts.control", async (ctx, req) => stop(ctx, await body(req, stopSchema)), { mutation: true });
