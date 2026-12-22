import { body } from "@/server/crm/common";
import { archiveMap } from "@/server/crm/product-map";
import { archiveMapSchema } from "@/server/crm/product-map-shared";
import { crmRoute } from "@/server/crm/route";

export const POST = crmRoute("maps.activate", async (ctx, req, p) => archiveMap(ctx, p.id!, (await body(req, archiveMapSchema)).reason), { mutation: true });
