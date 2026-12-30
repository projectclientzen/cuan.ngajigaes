// Saklar "Kirim nyata" per alur/tema (B9). Bawaan MATI: pesan otomatis dibuat bermode `simulation` seperti sebelumnya.
// Hanya bisa dinyalakan di APP_MODE=live dengan pengiriman terbuka, adaptor nyata siap, dan setelah satu uji internal ke nomor
// tercatat berhasil untuk alur itu. Henti darurat, STOP, jam kirim dan batas frekuensi tetap berlaku lewat pengendali.
import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { z } from "zod";
import { decideSend, DEFAULT_LIMITS } from "@/domain/woowa/dispatch";
import { maskPhone, normalizePhoneId } from "@/domain/woowa/phone";
import { findWoowaTemplate, previewCases } from "@/domain/woowa/templates";
import { audit } from "@/server/audit";
import { CrmError, isUuid } from "@/server/crm/common";
import { maybeOne, rows, withTx, type Queryable } from "@/server/db/tx";
import { getEnv, type Env } from "@/server/env";
import { autoStop } from "./controller";
import { phoneDestKey } from "./identity";
import { woowaSendUnlocked } from "./locked";
import { PgWoowaStore } from "./pg";
import { auditNumber, refuseCustomerNumber } from "./settings";
import { WoowaLockedError, type SendResult, type WoowaTransport } from "./transport";

type GateEnv = Pick<Env, "mode" | "woowaSendEnabled" | "connectorsEnabled">;

export const FLOW_KEY = /^(postpurchase|(pipeline|theme):[0-9a-f-]{36})$/;
const flowKey = z.string().regex(FLOW_KEY, "alur tidak dikenal");
export const switchSchema = z.object({ flow_key: flowKey, on: z.boolean() });
export const testSchema = z.object({ flow_key: flowKey, number: z.string().min(8).max(30) });

/**
 * Mode pesan otomatis yang baru diantrekan. `for share` membuat pematian saklar menunggu transaksi antrean yang sedang
 * berjalan, sehingga pesannya ikut dikembalikan ke simulasi.
 */
export async function realSendMode(q: Queryable, storeUuid: string, key: string, env: GateEnv = getEnv()): Promise<"simulation" | "production"> {
  if (!woowaSendUnlocked(env)) return "simulation";
  const r = await maybeOne<{ enabled: boolean }>(q, "select enabled from woowa_live_switch where store_id = $1 and flow_key = $2 for share", [storeUuid, key]);
  return r?.enabled ? "production" : "simulation";
}

export interface SwitchDeps {
  pool: Pool;
  storeUuid: string;
  env: GateEnv;
  transport: WoowaTransport;
  now: Date;
}

/** Alasan saklar tidak bisa dinyalakan di lingkungan ini; null = bisa. */
export function unavailableReason(env: GateEnv, transport: WoowaTransport): { code: string; message: string } | null {
  if (env.mode !== "live") return { code: "LIVE_ONLY", message: "Kirim nyata hanya tersedia di mode live." };
  if (!woowaSendUnlocked(env)) return { code: "SEND_DISABLED", message: "Pengiriman WooWa dimatikan di server (WOOWA_SEND_ENABLED dan CONNECTORS_ENABLED)." };
  if (!transport.real || !transport.ready()) return { code: "TRANSPORT_NOT_READY", message: "Adaptor WooWa nyata belum siap (kunci atau sesi)." };
  return null;
}
const requireAvailable = (d: SwitchDeps): void => {
  const r = unavailableReason(d.env, d.transport);
  if (r) throw new CrmError(409, r.code, r.message);
};

/** Status semua saklar dan alur yang sudah lulus uji internal. Tanpa PII. */
export async function switchStatus(q: Queryable, storeUuid: string): Promise<{ on: string[]; tested: string[] }> {
  const [on, tested] = await Promise.all([
    rows<{ flow_key: string }>(q, "select flow_key from woowa_live_switch where store_id = $1 and enabled order by flow_key", [storeUuid]),
    rows<{ flow_key: string }>(q, "select distinct flow_key from woowa_flow_tests where store_id = $1 and ok order by flow_key", [storeUuid]),
  ]);
  return { on: on.map((r) => r.flow_key), tested: tested.map((r) => r.flow_key) };
}

/** Kunci template pesan milik satu alur (versi aktif). Sekaligus memastikan alur milik toko ini. */
async function templatesOf(q: Queryable, storeUuid: string, key: string): Promise<string[]> {
  if (key === "postpurchase") return ["pascabeli_terima_kasih"];
  const [kind, id] = key.split(":") as [string, string];
  const found = isUuid(id) && (await maybeOne(q, `select 1 as x from ${kind === "pipeline" ? "pipelines" : "product_themes"} where id = $1 and store_id = $2`, [id, storeUuid]));
  if (!found) throw new CrmError(404, "NOT_FOUND", "Alur tidak ditemukan.");
  const list = await rows<{ k: string }>(
    q,
    kind === "pipeline"
      ? `select s.config->'template'->>'key' as k from steps s join workflows w on w.id = s.workflow_id
          where w.pipeline_id = $1 and w.status = 'active' and s.kind = 'message' order by s.x, s.y, s.step_key`
      : `select g.template_key as k from theme_rungs g join theme_versions v on v.id = g.version_id
          where v.theme_id = $1 and v.status = 'active' and g.active and g.template_key is not null order by g.priority, g.rung_key`,
    [id],
  );
  return [...new Set(list.map((r) => r.k).filter(Boolean))];
}

/** Uji kirim ke nomor internal tercatat: pesan contoh dari template pertama alur, lewat fungsi keputusan yang sama. */
export async function testSend(d: SwitchDeps, actorId: string, input: z.output<typeof testSchema>): Promise<{ ok: boolean; code: string | null; template_key: string }> {
  requireAvailable(d);
  const e164 = normalizePhoneId(input.number);
  const store = new PgWoowaStore(d.pool, d.storeUuid, () => d.now);
  const policy = await store.getPolicy();
  if (!e164 || !policy.internalNumbers.includes(e164)) throw new CrmError(422, "NOT_INTERNAL_NUMBER", "Nomor belum tercatat sebagai nomor uji internal.");
  await refuseCustomerNumber(store, [e164]); // bisa menjadi kontak sesudah disimpan
  const key = (await templatesOf(d.pool, d.storeUuid, input.flow_key))[0];
  const tpl = key ? findWoowaTemplate(key, 1) : undefined;
  if (!tpl) throw new CrmError(422, "NO_MESSAGE", "Alur ini belum punya pesan pada versi aktif.");

  const blocked = (await maybeOne(d.pool, "select 1 as x from message_blocks where store_id = $1 and dest_key = $2", [d.storeUuid, phoneDestKey(e164)])) !== null;
  const dec = decideSend(
    { source: "broadcast", purpose: "info", mode: "internal_test", attempts: 0, holds: 0, expiresAt: null },
    {
      now: d.now, sendEnabled: true, senderHalted: (await store.getSender()).halted, transportReady: d.transport.ready(), realTransport: true, paused: false, cancelled: false,
      destinationBlocked: blocked, consent: "granted", payment: "na", intent: "na", owns: "na", link: "na", versionOk: true, templateApproved: tpl.status === "approved",
      internalAllowed: true, sentAuto24h: 0, sentPromo7d: 0, sentToday: 0,
    },
    DEFAULT_LIMITS,
  );
  if (dec.action !== "send") throw new CrmError(409, dec.code, "Uji internal tidak boleh dikirim sekarang (STOP, henti darurat, atau di luar jam kirim).");

  let res: SendResult | { kind: "locked"; halt?: string };
  try {
    res = await d.transport.send({ idempotencyKey: `flowtest:${input.flow_key}:${randomUUID()}`, to: e164, text: `[UJI] ${previewCases(tpl)[0]!.text}`, template: { key: tpl.key, version: tpl.version } });
  } catch (e) {
    res = e instanceof WoowaLockedError ? { kind: "locked", halt: e.halt } : { kind: "timeout" };
  }
  if (res.kind === "locked" && res.halt) await autoStop(store, res.halt, d.now);
  const ok = res.kind === "accepted";
  const code = res.kind === "accepted" ? null : res.kind === "rejected" ? res.code : res.kind === "locked" ? "TRANSPORT_DOWN" : "TIMEOUT_UNKNOWN";
  await d.pool.query(
    "insert into woowa_flow_tests (store_id, flow_key, template_key, dest_masked, ok, code, provider_ref, tested_by, at) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
    [d.storeUuid, input.flow_key, tpl.key, maskPhone(e164), ok, code, res.kind === "accepted" ? res.providerRef : null, actorId, d.now],
  );
  await audit(d.pool, { action: "woowa.flow_test", entity: "flow", entityId: input.flow_key, storeUuid: d.storeUuid, actorId, after: { ok, code, template_key: tpl.key, destination: auditNumber(e164), bentuk_respons: d.transport.lastShape } });
  return { ok, code, template_key: tpl.key };
}

/** Pesan antre milik alur ini kembali ke simulasi saat saklar dimatikan. */
const QUEUED_OF: Record<"postpurchase" | "pipeline" | "theme", string> = {
  postpurchase: "source = 'postpurchase'",
  pipeline: "source = 'flow' and source_ref in (select ft.id::text from flow_tokens ft join runs r on r.id = ft.run_id where r.pipeline_id = $2::uuid)",
  theme: "source = 'peta' and source_ref in (select q.id::text from offer_queue q join theme_rungs g on g.id = q.rung_id join theme_versions v on v.id = g.version_id where v.theme_id = $2::uuid)",
};

export async function setSwitch(d: SwitchDeps, actorId: string, input: z.output<typeof switchSchema>): Promise<{ flow_key: string; on: boolean; reverted: number }> {
  await templatesOf(d.pool, d.storeUuid, input.flow_key); // alur harus milik toko ini
  if (input.on) {
    requireAvailable(d);
    if (!(await switchStatus(d.pool, d.storeUuid)).tested.includes(input.flow_key)) {
      throw new CrmError(409, "TEST_REQUIRED", "Kirim uji internal yang berhasil dulu untuk alur ini.");
    }
  }
  return withTx(async (tx) => {
    await tx.query(
      `insert into woowa_live_switch (store_id, flow_key, enabled, changed_by, changed_at) values ($1, $2, $3, $4, $5)
       on conflict (store_id, flow_key) do update set enabled = excluded.enabled, changed_by = excluded.changed_by, changed_at = excluded.changed_at`,
      [d.storeUuid, input.flow_key, input.on, actorId, d.now],
    );
    let reverted = 0;
    if (!input.on) {
      const [kind, id] = input.flow_key.split(":") as [keyof typeof QUEUED_OF, string | undefined];
      const r = await tx.query(`update messages set mode = 'simulation', updated_at = now() where store_id = $1 and status = 'queued' and mode = 'production' and ${QUEUED_OF[kind]}`, id ? [d.storeUuid, id] : [d.storeUuid]);
      reverted = r.rowCount ?? 0;
    }
    await audit(tx, { action: "woowa.live_switch", entity: "flow", entityId: input.flow_key, storeUuid: d.storeUuid, actorId, after: { on: input.on, reverted } });
    return { flow_key: input.flow_key, on: input.on, reverted };
  }, d.pool);
}
