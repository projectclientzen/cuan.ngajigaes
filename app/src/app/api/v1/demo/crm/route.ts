import { errorJson } from "@/server/auth";
import { body } from "@/server/crm/common";
import { crmDemoControl, demoSchema } from "@/server/crm/demo-control";
import { crmRoute } from "@/server/crm/route";
import { getEnv } from "@/server/env";

const inner = crmRoute("demo.control", async (ctx, req) => crmDemoControl(ctx, await body(req, demoSchema)), { mutation: true });

export async function POST(req: Request) {
  // Kontrol skenario hanya ada di demo/test; di live rutenya tidak ada.
  if (getEnv().mode === "live") return errorJson(404, "NOT_FOUND", "Tidak ditemukan.");
  return inner(req);
}
