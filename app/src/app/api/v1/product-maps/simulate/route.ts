import { body } from "@/server/crm/common";
import { simulateMap } from "@/server/crm/product-map";
import { simulateMapSchema } from "@/server/crm/product-map-shared";
import { crmRoute } from "@/server/crm/route";

export const POST = crmRoute("maps.read", async (ctx, req) => simulateMap(ctx, await body(req, simulateMapSchema)), { mutation: true });
