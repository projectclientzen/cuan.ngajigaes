import { body } from "@/server/crm/common";
import { activateMap } from "@/server/crm/product-map";
import { activateMapSchema } from "@/server/crm/product-map-shared";
import { crmRoute } from "@/server/crm/route";

// Sensitif (MFA segar di test/live), hanya pemilik.
export const POST = crmRoute("maps.activate", async (ctx, req, p) => activateMap(ctx, p.id!, await body(req, activateMapSchema)), { mutation: true });
