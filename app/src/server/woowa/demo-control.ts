// Kontrol skenario WooWa untuk demo dan uji (hanya APP_MODE demo/test; di live rutenya 404): jalankan antrean, majukan jam,
// atur hasil transport tiruan, simulasikan callback penyedia dan balasan STOP. Semua lewat transport perekam: tidak ada pesan keluar.
import { z } from "zod";
import { isStopKeyword } from "@/domain/woowa/phone";
import type { AuthContext } from "@/server/auth";
import { CrmError, crmNow } from "@/server/crm/common";
import { crmDemoControl } from "@/server/crm/demo-control";
import { getEnv } from "@/server/env";
import { dispatchDue, reconcileUnknown } from "./controller";
import { recordingTransport } from "./index";
import { svcFor } from "./service";
import { afterDemoTick } from "./demo";
import { woowaTick } from "./tick";
import { EVIDENCE_KINDS } from "@/domain/woowa/types";

export const woowaDemoSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("run") }),
  z.object({ action: z.literal("advance"), minutes: z.number().int().min(1).max(60 * 24 * 30) }),
  z.object({ action: z.literal("script"), mode: z.enum(["accept", "reject_temporary", "reject_permanent", "timeout_received", "timeout_lost"]) }),
  z.object({ action: z.literal("callback"), message_id: z.string().uuid(), kind: z.enum(EVIDENCE_KINDS) }),
  z.object({ action: z.literal("stop_reply"), message_id: z.string().uuid(), text: z.string().max(40).default("STOP") }),
  z.object({ action: z.literal("check_unknown") }),
]);

export async function woowaDemoControl(ctx: AuthContext, input: z.output<typeof woowaDemoSchema>) {
  if (getEnv().mode === "live") throw new CrmError(404, "NOT_FOUND", "Tidak ditemukan.");
  const rec = recordingTransport();
  switch (input.action) {
    case "script":
      rec.setScript(input.mode);
      return { script: input.mode };
    case "advance":
      // Jam CRM sama dengan jam pengiriman; crmDemoControl juga menjalankan putaran pengiriman.
      return { clock: ((await crmDemoControl(ctx, { action: "advance", minutes: input.minutes })) as { clock: string }).clock, sends: rec.sends.length };
    case "run": {
      if (!ctx.storeUuid) {
        const r = await afterDemoTick();
        return { ...r, sends: rec.sends.length };
      }
      const r = await woowaTick(ctx.storeUuid, await crmNow(ctx.storeUuid));
      return { ...r, sends: rec.sends.length };
    }
    case "check_unknown": {
      const svc = await svcFor(ctx);
      return { ...(await reconcileUnknown(svc)), sends: rec.sends.length };
    }
    case "callback": {
      const svc = await svcFor(ctx);
      const m = await svc.store.getMessage(input.message_id);
      if (!m) throw new CrmError(404, "NOT_FOUND", "Pesan tidak ditemukan.");
      const ev = rec.progress(m.dedupKey, input.kind);
      if (!ev) throw new CrmError(409, "NOT_AT_PROVIDER", "Penyedia tiruan belum menerima pesan ini.");
      const r = await svc.store.recordProviderEvent({ eventKey: ev.eventKey, kind: input.kind, providerRef: ev.providerRef, occurredAt: svc.store.now() }, svc.store.now());
      return { ...r, status: r.status };
    }
    case "stop_reply": {
      const svc = await svcFor(ctx);
      if (!isStopKeyword(input.text)) return { stop: false };
      const m = await svc.store.getMessage(input.message_id);
      if (!m) throw new CrmError(404, "NOT_FOUND", "Pesan tidak ditemukan.");
      const who = await svc.store.describeContacts([m.contactId]);
      const e164 = who.get(m.contactId)?.e164;
      if (!e164) throw new CrmError(409, "NO_DESTINATION", "Kontak tidak punya nomor.");
      return { stop: true, ...(await svc.store.stopDestination(e164, "stop_reply", `inbound:${m.id}:stop`, svc.store.now(), null)) };
    }
  }
}

export { dispatchDue };
