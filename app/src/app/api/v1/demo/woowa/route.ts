import { errorJson } from "@/server/auth";
import { body } from "@/server/crm/common";
import { crmRoute } from "@/server/crm/route";
import { getEnv } from "@/server/env";
import { woowaDemoControl, woowaDemoSchema } from "@/server/woowa/demo-control";

const inner = crmRoute("demo.control", async (ctx, req) => woowaDemoControl(ctx, await body(req, woowaDemoSchema)), { mutation: true });

export async function POST(req: Request) {
  // Kontrol skenario hanya ada di demo/test; di live rutenya tidak ada.
  if (getEnv().mode === "live") return errorJson(404, "NOT_FOUND", "Tidak ditemukan.");
  return inner(req);
}
