// Kontrol jam virtual CRM untuk uji dan demo (hanya APP_MODE demo/test; di live rutenya 404).
// Memajukan jam tidak mengirim apa pun: yang dijalankan hanyalah putaran evaluator CRM terhadap basis data uji.

import { randomUUID } from "node:crypto";
import { z } from "zod";
import { audit } from "@/server/audit";
import type { AuthContext } from "@/server/auth";
import { withTx } from "@/server/db/tx";
import { getEnv } from "@/server/env";
import { CrmError, crmNow, db, requireStoreUuid } from "./common";
import * as demo from "./demo";
import { recordReply as recordDemoReply } from "./demo-maps";
import { afterDemoTick } from "@/server/woowa/demo";
import { woowaTick } from "@/server/woowa/tick";
import { recordReply } from "./product-map";
import { runTick } from "./runtime";

export const demoSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("tick") }),
  z.object({ action: z.literal("advance"), minutes: z.number().int().min(1).max(60 * 24 * 60) }),
  z.object({ action: z.literal("set_clock"), at: z.string().datetime({ offset: true }) }),
  z.object({ action: z.literal("reset_clock") }),
  // Demo U07: kontak membeli produk tujuan penawaran (order lunas pada jam virtual); count 2 membuat kandidat ganda.
  z.object({ action: z.literal("simulate_order"), deal_id: z.string().uuid(), count: z.number().int().min(1).max(3).default(1) }),
  // Adaptor simulasi balasan WA: di produksi peristiwa ini datang dari WooWa (belum terbukti, spesifikasi 8).
  z.object({ action: z.literal("reply"), contact_id: z.string().uuid() }),
]);

export async function crmDemoControl(ctx: AuthContext, input: z.output<typeof demoSchema>) {
  if (getEnv().mode === "live") throw new CrmError(404, "NOT_FOUND", "Tidak ditemukan.");
  if (input.action === "simulate_order") {
    if (ctx.storeUuid) throw new CrmError(422, "DEMO_ONLY", "Simulasi pembelian hanya tersedia di mode demo. Di mode uji, order masuk dari data transaksi.");
    const orders = demo.simulateOfferOrders(input.deal_id, input.count);
    const r = demo.demoControl({ action: "tick" });
    return { ...r, orders };
  }
  if (input.action === "reply") {
    if (!ctx.storeUuid) {
      const reply = recordDemoReply(input.contact_id);
      demo.demoControl({ action: "tick" });
      await afterDemoTick();
      return reply;
    }
    const store = requireStoreUuid(ctx);
    const at = await crmNow(store);
    const reply = await withTx((tx) => recordReply(tx, store, input.contact_id, `sim-${randomUUID()}`, at), db());
    await runTick(db(), store, at);
    await woowaTick(store, at);
    return reply;
  }
  if (!ctx.storeUuid) {
    const r = demo.demoControl(input);
    await afterDemoTick(); // P6: pesan alur diantrekan dan dikirim lewat pengendali (transport perekam)
    return r;
  }
  const storeUuid = requireStoreUuid(ctx);
  let now = await crmNow(storeUuid);
  if (input.action === "advance") now = new Date(now.getTime() + input.minutes * 60_000);
  if (input.action === "set_clock") now = new Date(input.at);
  await withTx(async (tx) => {
    if (input.action === "reset_clock") await tx.query("delete from crm_clock where store_id = $1", [storeUuid]);
    else if (input.action !== "tick") {
      await tx.query(
        "insert into crm_clock (store_id, virtual_now, updated_by) values ($1, $2, $3) on conflict (store_id) do update set virtual_now = excluded.virtual_now, updated_by = excluded.updated_by, updated_at = now()",
        [storeUuid, now, ctx.user.id],
      );
    }
    await audit(tx, { action: `crm.demo_${input.action}`, entity: "crm_clock", storeUuid, actorId: ctx.user.id, after: { now: now.toISOString() } });
  });
  if (input.action === "reset_clock") now = new Date();
  const stats = await runTick(db(), storeUuid, now);
  await woowaTick(storeUuid, now);
  return { clock: now.toISOString(), virtual: input.action !== "reset_clock", stats };
}
