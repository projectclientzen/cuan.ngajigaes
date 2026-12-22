import { body } from "@/server/crm/common";
import { saveMapDraft } from "@/server/crm/product-map";
import { draftMapSchema } from "@/server/crm/product-map-shared";
import { crmRoute } from "@/server/crm/route";

export const PUT = crmRoute("maps.edit", async (ctx, req, p) => saveMapDraft(ctx, p.id!, await body(req, draftMapSchema)), { mutation: true });
