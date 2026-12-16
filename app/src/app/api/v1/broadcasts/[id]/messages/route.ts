import { query } from "@/server/crm/common";
import { crmRoute } from "@/server/crm/route";
import { messages, messagesQuery } from "@/server/woowa/api";

export const GET = crmRoute("broadcasts.read", (ctx, req, p) => messages(ctx, p.id!, query(req, messagesQuery)));
