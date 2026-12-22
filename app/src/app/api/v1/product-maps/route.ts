import { body, query } from "@/server/crm/common";
import { createTheme, listMaps } from "@/server/crm/product-map";
import { rangeSchema, themeSchema } from "@/server/crm/product-map-shared";
import { crmRoute } from "@/server/crm/route";

// Pengamat hanya punya maps.summary: respons disusun tanpa draf dan pengaturan (buildList).
export const GET = crmRoute("maps.summary", async (ctx, req) => listMaps(ctx, query(req, rangeSchema)));
export const POST = crmRoute("maps.edit", async (ctx, req) => createTheme(ctx, await body(req, themeSchema)), { mutation: true });
