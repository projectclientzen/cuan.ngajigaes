// Koreksi dan penghapusan data pelanggan atas permintaan (PRD 18, Fase A3). Hanya pemilik (izin privacy.manage, MFA segar,
// alasan wajib). Yang dihapus atau disamarkan: nama, nilai identitas (nomor, email), teks bebas (catatan tugas, alasan,
// konteks pesan, referensi bayar, payload event mentah yang memuat ID pelanggan). Yang dipertahankan: baris order dan
// seluruh angka keuangan, riwayat izin (consent_log) dan, bila kontak pernah opt-out, blokir nomor lewat hash IDENTITY_KEY.
// Mengulang permintaan yang sama tidak mengubah apa pun (idempoten). Demo: versi dalam memori (crm/demo.ts).
import { audit } from "@/server/audit";
import type { AuthContext } from "@/server/auth";
import { appendOutbox } from "@/server/db/outbox";
import { maybeOne, rows, withTx } from "@/server/db/tx";
import { CrmError, crmNow, db, parseId, requireStoreUuid } from "@/server/crm/common";
import * as demo from "@/server/crm/demo";
import { cancelContactTokens } from "@/server/crm/runtime";
import { blockContactDestinations, forgetTestNumbers } from "@/server/woowa/pg-outbound";
import { ERASED_NAME, type ErasureRequest } from "@/domain/retention";
import type { DataRequestDto, DataRequestResult } from "@/types/ops";

const likeEscape = (s: string): string => s.replace(/[\\%_]/g, (m) => `\\${m}`);

export async function requestDataChange(ctx: AuthContext, input: ErasureRequest): Promise<DataRequestResult> {
  if (!ctx.storeUuid) return demo.dataRequest(ctx, input);
  const storeUuid = requireStoreUuid(ctx);
  const id = parseId(input.contact_id, "Kontak");
  const now = await crmNow(storeUuid);
  return withTx(async (tx) => {
    const c = await maybeOne<{ external_id: string | null; erased_at: Date | null }>(tx, "select external_id, erased_at from contacts where id = $1 and store_id = $2 for update", [id, storeUuid]);
    if (!c) throw new CrmError(404, "NOT_FOUND", "Kontak tidak ditemukan.");
    const record = async (summary: Record<string, number | string>) => {
      await tx.query("insert into data_subject_requests (store_id, contact_id, kind, reason, actor_id, summary, created_at) values ($1, $2, $3, $4, $5, $6::jsonb, $7)", [storeUuid, id, input.kind, input.reason.trim(), ctx.user.id, JSON.stringify(summary), now]);
      await audit(tx, { action: input.kind === "erase" ? "privacy.erase" : "privacy.correct", entity: "privacy", entityId: id, storeUuid, actorId: ctx.user.id, reason: input.reason, after: summary });
      await appendOutbox(tx, storeUuid, "contact", id);
    };

    if (input.kind === "correct") {
      if (c.erased_at) throw new CrmError(409, "ERASED", "Data kontak ini sudah dihapus dan tidak bisa dikoreksi.");
      await tx.query("update contacts set display_name = $3 where id = $1 and store_id = $2", [id, storeUuid, input.display_name]);
      const summary = { fields: 1 };
      await record(summary);
      return { ok: true, kind: "correct", contact_id: id, already: false, summary };
    }

    if (c.erased_at) return { ok: true, kind: "erase", contact_id: id, already: true, summary: {} };

    const ids = await rows<{ id: string }>(tx, "select id from identities where contact_id = $1", [id]);
    // 1. Izin pemasaran dicabut. Bila kontak SUDAH opt-out, nomornya diblokir lewat hash (SEBELUM nilai nomor disamarkan).
    let revoked = 0;
    let wasOptOut = false;
    const evidence = `erase:${ctx.user.id}:${now.toISOString()}`;
    for (const i of ids) {
      const last = await maybeOne<{ status: string }>(tx, "select status from consent_log where identity_id = $1 and purpose = 'marketing' order by recorded_at desc, (status = 'revoked') desc, id limit 1", [i.id]);
      if (last?.status === "revoked") {
        wasOptOut = true;
        continue;
      }
      await tx.query("insert into consent_log (identity_id, purpose, status, source, proof_ref, policy_version, recorded_at) values ($1, 'marketing', 'revoked', 'data_erasure', $2, 'crm-1', $3)", [i.id, evidence, now]);
      revoked++;
    }
    const tokens = await cancelContactTokens(tx, storeUuid, id, "OPT_OUT", now);
    let blocked = 0;
    let cancelled = 0;
    if (wasOptOut) {
      const b = await blockContactDestinations(tx, storeUuid, id, "data_erasure", evidence, now);
      blocked = b.blocked;
      cancelled = b.cancelled;
    }
    // Pesan yang masih antre tidak boleh keluar setelah datanya hilang.
    const q = await tx.query("update messages set status = 'blocked', block_code = 'OPT_OUT', hold_code = null, updated_at = $3 where store_id = $1 and contact_id = $2 and status = 'queued'", [storeUuid, id, now]);
    cancelled += q.rowCount ?? 0;

    // Jejak nomor di luar identitas (dibaca SEBELUM nilainya disamarkan): nomor uji internal dan ID pesan uji kirim.
    await forgetTestNumbers(tx, storeUuid, id);
    await tx.query("select ng_scrub_provider_ref($1, $2)", [storeUuid, id]);

    // 2. Identitas: nilai dikosongkan dan hash pencarian diacak (tidak bisa disambungkan lagi ke nomor yang sama).
    const idn = await tx.query("update identities set value_enc = 'erased:v1', verified_at = null, lookup_hash = replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '') where contact_id = $1", [id]);

    // 3. Teks bebas pada baris yang terkait.
    const orderExt = (await rows<{ external_id: string }>(tx, "select external_id from orders where store_id = $1 and contact_id = $2", [storeUuid, id])).map((r) => r.external_id);
    const intentExt = (await rows<{ external_id: string }>(tx, "select external_id from intents where store_id = $1 and contact_id = $2", [storeUuid, id])).map((r) => r.external_id);
    await tx.query("update orders set pay_ref = null where store_id = $1 and contact_id = $2 and pay_ref is not null", [storeUuid, id]);
    await tx.query("update intents set recovery_ref = null where store_id = $1 and contact_id = $2 and recovery_ref is not null", [storeUuid, id]);
    const tasks = await tx.query("update tasks set note = null, title = case when kind = 'optout_note' then title else 'Tugas pelanggan (data dihapus)' end where store_id = $1 and contact_id = $2", [storeUuid, id]);
    await tx.query("update deals set loss_reason = case when stage = 'hilang' then 'data dihapus' else null end where store_id = $1 and contact_id = $2 and loss_reason is not null", [storeUuid, id]);
    // Hanya fungsi pembersih (migrasi 0960) yang boleh mengosongkan stage_history.reason; tidak ada bendera sesi.
    await tx.query("select ng_scrub_stage_history_reason($1, $2)", [storeUuid, id]);
    const msgs = await tx.query("update messages set context = '{}'::jsonb, last_error = null, resolution_note = null, provider_ref = null where store_id = $1 and contact_id = $2", [storeUuid, id]);

    // Tag bebas dan jejak balasan WA (ID pesan dari penyedia bisa memuat nomor).
    await tx.query("delete from contact_tags where contact_id = $1 and store_id = $2", [id, storeUuid]);
    await tx.query("delete from contact_replies where contact_id = $1 and store_id = $2", [id, storeUuid]);

    // 4. Payload event mentah yang memuat ID pelanggan, order atau intent (hanya event yang sudah selesai; yang belum
    //    diproses dibiarkan agar tidak merusak pemrosesan, dan dihitung di ringkasan).
    const extIds = [c.external_id, ...orderExt, ...intentExt].filter((x): x is string => !!x);
    let payloads = 0;
    let pending = 0;
    if (extIds.length > 0) {
      const patterns = extIds.map((e) => `%"${likeEscape(e)}"%`);
      const done = await tx.query("update event_inbox set payload = '{\"redacted\":true}'::jsonb where store_id = $1 and state in ('applied', 'ignored', 'quarantined') and payload <> '{\"redacted\":true}'::jsonb and (external_event_id = any($2::text[]) or payload::text like any($3::text[]))", [storeUuid, extIds, patterns]);
      payloads = done.rowCount ?? 0;
      const p = await tx.query<{ n: string }>("select count(*) as n from event_inbox where store_id = $1 and state not in ('applied', 'ignored', 'quarantined') and (external_event_id = any($2::text[]) or payload::text like any($3::text[]))", [storeUuid, extIds, patterns]);
      pending = Number(p.rows[0]!.n);
    }

    // 5. Kontak sendiri. Baris tetap ada agar order dan bukti izin tetap tersambung.
    await tx.query("update contacts set display_name = $3, external_id = null, erased_at = $4 where id = $1 and store_id = $2", [id, storeUuid, ERASED_NAME, now]);

    const summary = { identities: idn.rowCount ?? 0, consent_revoked: revoked, tokens_cancelled: tokens, messages_cancelled: cancelled, numbers_blocked: blocked, tasks_cleaned: tasks.rowCount ?? 0, messages_cleaned: msgs.rowCount ?? 0, payloads_redacted: payloads, payloads_pending: pending };
    await record(summary);
    return { ok: true, kind: "erase", contact_id: id, already: false, summary };
  });
}

export async function listDataRequests(ctx: AuthContext, limit = 50): Promise<DataRequestDto[]> {
  if (!ctx.storeUuid) return demo.listDataRequests();
  const storeUuid = requireStoreUuid(ctx);
  const r = await rows<{ id: string; created_at: Date; kind: "erase" | "correct"; contact_id: string; by: string | null; reason: string; summary: Record<string, number | string> }>(
    db(),
    "select r.id, r.created_at, r.kind, r.contact_id, u.display_name as by, r.reason, r.summary from data_subject_requests r left join users u on u.id = r.actor_id where r.store_id = $1 order by r.created_at desc, r.id limit $2",
    [storeUuid, limit],
  );
  return r.map((x) => ({ id: x.id, at: x.created_at.toISOString(), kind: x.kind, contact_id: x.contact_id, by: x.by, reason: x.reason, summary: x.summary }));
}
