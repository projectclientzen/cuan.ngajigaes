// Kontak: daftar, profil, izin per tujuan, kepemilikan produk (termasuk lewat bundel), peluang, tag, tugas dan pemantauan.
// Identitas mengikuti izin: pemilik/CS melihat nama, marketing nama tersamarkan, tanpa izin = tersembunyi.
// Nomor dan email tidak pernah dikembalikan oleh API ini (hanya jenis identitas dan status verifikasi).

import * as demo from "./demo";
import { z } from "zod";
import { LINK_REASON_TEXT, type LinkReason } from "@/domain/pipeline/offer-link";
import { reasonText } from "@/domain/pipeline/types";
import { DEAL_KIND_LABEL, TAG_PATTERN } from "@/domain/pipeline/config";
import { parseTagCsv, TAG_CSV_MAX_BYTES, tagImportResult } from "@/domain/tag-import";
import { audit } from "@/server/audit";
import type { AuthContext } from "@/server/auth";
import { appendOutbox } from "@/server/db/outbox";
import { maybeOne, rows, toSafeInt, withTx, type Queryable } from "@/server/db/tx";
import { CrmError, crmNow, db, initialsOf, labelName, money, parseId, requireContactScope, requireStoreUuid } from "./common";
import { explain } from "./explain";
import { blockContactDestinations } from "@/server/woowa/pg-outbound";
import { cancelContactTokens } from "./runtime";

export const listSchema = z.object({
  tab: z.enum(["all", "active", "inactive"]).default("all"),
  q: z.string().trim().max(100).optional(),
  cursor: z.coerce.number().int().min(0).max(1_000_000).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(10),
});

const likeEscape = (s: string) => s.replace(/[\\%_]/g, (m) => `\\${m}`);

export async function listContacts(ctx: AuthContext, input: z.output<typeof listSchema>) {
  if (!ctx.storeUuid) return demo.listContacts(ctx, input);
  const storeUuid = requireStoreUuid(ctx);
  const { assignedOnly } = requireContactScope(ctx);
  const args: unknown[] = [storeUuid];
  const where: string[] = ["c.store_id = $1"];
  if (assignedOnly) {
    args.push(ctx.user.id);
    where.push(`c.owner_id = $${args.length}`);
  }
  if (input.tab === "active") where.push("ng_contact_consent(c.id, 'marketing') = 'granted'");
  if (input.tab === "inactive") where.push("ng_contact_consent(c.id, 'marketing') <> 'granted'");
  if (input.q) {
    args.push(`%${likeEscape(input.q)}%`);
    where.push(`(c.display_name ilike $${args.length} escape '\\' or exists (select 1 from orders o where o.contact_id = c.id and o.external_id ilike $${args.length} escape '\\'))`);
  }
  const cond = where.join(" and ");
  const total = await maybeOne<{ n: string }>(db(), `select count(*)::text as n from contacts c where ${cond}`, args);
  args.push(input.limit + 1, input.cursor);
  const list = await rows<{
    id: string; display_name: string; owner_id: string | null; owner_name: string | null; paid_orders: string; spent: string; consent: string; tags: string[];
  }>(
    db(),
    `select c.id, c.display_name, c.owner_id, u.display_name as owner_name,
            (select count(*) from orders o where o.contact_id = c.id and o.paid_at is not null)::text as paid_orders,
            (select coalesce(sum(o.goods_net), 0) from orders o where o.contact_id = c.id and o.paid_at is not null)::text as spent,
            ng_contact_consent(c.id, 'marketing') as consent,
            coalesce((select array_agg(t.name order by t.name) from contact_tags t where t.contact_id = c.id), '{}') as tags
       from contacts c left join users u on u.id = c.owner_id
      where ${cond}
      order by c.display_name, c.id
      limit $${args.length - 1} offset $${args.length}`,
    args,
  );
  const page = list.slice(0, input.limit);
  return {
    items: page.map((c) => {
      const name = labelName(ctx, c.display_name);
      return {
        id: c.id,
        name,
        initials: initialsOf(name),
        paid_orders: toSafeInt(c.paid_orders),
        total_spent: money(c.spent),
        marketing_consent: c.consent as "granted" | "revoked" | "none",
        owner: c.owner_id ? { id: c.owner_id, name: c.owner_name } : null,
        tags: c.tags,
      };
    }),
    total: toSafeInt(total?.n ?? "0"),
    next_cursor: list.length > input.limit ? input.cursor + input.limit : null,
    filters: { tab: input.tab, q: input.q ?? null },
  };
}

const KIND_LABEL: Record<string, string> = { phone: "WhatsApp/telepon", email: "Email", provider_id: "ID penyedia" };

async function loadContact(q: Queryable, ctx: AuthContext, storeUuid: string, id: string) {
  const { assignedOnly } = requireContactScope(ctx);
  const c = await maybeOne<{ id: string; display_name: string; first_seen: Date; owner_id: string | null; owner_name: string | null }>(
    q,
    `select c.id, c.display_name, c.first_seen, c.owner_id, u.display_name as owner_name
       from contacts c left join users u on u.id = c.owner_id
      where c.id = $1 and c.store_id = $2 ${assignedOnly ? "and c.owner_id = $3" : ""}`,
    assignedOnly ? [id, storeUuid, ctx.user.id] : [id, storeUuid],
  );
  // Kontak di luar cakupan tampil sama seperti tidak ada (tidak membocorkan keberadaan).
  if (!c) throw new CrmError(404, "NOT_FOUND", "Kontak tidak ditemukan.");
  return c;
}

export async function getContact(ctx: AuthContext, rawId: string) {
  if (!ctx.storeUuid) return demo.getContact(ctx, rawId);
  const storeUuid = requireStoreUuid(ctx);
  const id = parseId(rawId, "Kontak");
  const c = await loadContact(db(), ctx, storeUuid, id);
  const name = labelName(ctx, c.display_name);

  const [identities, consentRows, orders, owned, deals, stageHist, tags, tasks, tokens, flowHist, marketing, transactional] = await Promise.all([
    rows<{ kind: string; verified_at: Date | null }>(db(), "select kind, verified_at from identities where contact_id = $1 order by created_at", [id]),
    rows<{ id: string; purpose: string; status: string; source: string; has_proof: boolean; policy_version: string | null; recorded_at: Date; kind: string }>(
      db(),
      `select l.id, l.purpose, l.status, l.source, l.proof_ref is not null as has_proof, l.policy_version, l.recorded_at, i.kind
         from consent_log l join identities i on i.id = l.identity_id where i.contact_id = $1 order by l.recorded_at desc, l.id limit 30`,
      [id],
    ),
    rows<{ id: string; external_id: string; ordered_at: Date; payment_status: string; paid_at: Date | null; invoice_total: string; goods_net: string }>(
      db(),
      "select id, external_id, ordered_at, payment_status, paid_at, invoice_total::text, goods_net::text from orders where contact_id = $1 and store_id = $2 order by ordered_at desc limit 20",
      [id, storeUuid],
    ),
    rows<{ product_id: string; name: string; sku: string; via_bundle_id: string | null; via_name: string | null; order_ext: string | null }>(
      db(),
      `select p.product_id, pr.name, pr.sku, p.via_bundle_id, b.name as via_name, o.external_id as order_ext
         from ng_contact_products($2, $1) p join products pr on pr.id = p.product_id
         left join products b on b.id = p.via_bundle_id left join orders o on o.id = p.order_id order by pr.name`,
      [id, storeUuid],
    ),
    rows<{
      id: string; kind: string; stage: string; potential: string; opened_at: Date; closed_at: Date | null; loss_reason: string | null; pipeline_name: string | null;
      origin_ext: string | null; result_ext: string | null; result_paid_at: Date | null; target_name: string | null;
      link_state: "linked" | "ambiguous" | null; link_reason: LinkReason | null; actual_value: string | null; cand_ext: string[] | null;
    }>(
      db(),
      `select d.id, d.kind, d.stage, d.potential::text, d.opened_at, d.closed_at, d.loss_reason, pl.name as pipeline_name,
              oo.external_id as origin_ext, ro.external_id as result_ext, ro.paid_at as result_paid_at, tp.name as target_name,
              d.link_state, d.link_reason, d.actual_value::text, 
              (select array_agg(co.external_id order by co.external_id) from deal_link_candidates c join orders co on co.id = c.order_id where c.deal_id = d.id) as cand_ext
         from deals d left join pipelines pl on pl.id = d.pipeline_id
         left join orders oo on oo.id = d.origin_order_id left join orders ro on ro.id = d.result_order_id
         left join offers f on f.id = d.offer_id left join products tp on tp.id = f.target_id
        where d.contact_id = $1 and d.store_id = $2 order by d.opened_at desc, d.id`,
      [id, storeUuid],
    ),
    rows<{ deal_id: string; previous_stage: string | null; next_stage: string; changed_at: Date; reason: string | null; source: string }>(
      db(),
      `select h.deal_id, h.previous_stage, h.next_stage, h.changed_at, h.reason, h.source from stage_history h join deals d on d.id = h.deal_id
        where d.contact_id = $1 and d.store_id = $2 order by h.changed_at desc, h.id limit 30`,
      [id, storeUuid],
    ),
    rows<{ name: string }>(db(), "select name from contact_tags where contact_id = $1 order by name", [id]),
    rows<{ id: string; title: string; kind: string; status: string; due_at: Date | null; assignee_id: string | null; assignee_name: string | null; note: string | null; created_at: Date }>(
      db(),
      `select t.id, t.title, t.kind, t.status, t.due_at, t.assignee_id, u.display_name as assignee_name, t.note, t.created_at
         from tasks t left join users u on u.id = t.assignee_id where t.contact_id = $1 and t.store_id = $2 order by t.created_at desc limit 20`,
      [id, storeUuid],
    ),
    rows<{ id: string; state: string; outcome: string | null; step_key: string; step_label: string; resume_at: Date | null; wait_kind: string | null; recheck_count: number; pipeline_name: string; pipeline_status: string; version: number }>(
      db(),
      `select t.id, t.state, t.outcome, s.step_key, s.label as step_label, t.resume_at, t.wait_kind, t.recheck_count, pl.name as pipeline_name, pl.status as pipeline_status, w.version
         from flow_tokens t join steps s on s.id = t.current_step_id join runs r on r.id = t.run_id join pipelines pl on pl.id = r.pipeline_id join workflows w on w.id = t.workflow_id
        where t.contact_id = $1 and t.store_id = $2 order by t.created_at desc limit 20`,
      [id, storeUuid],
    ),
    rows<{ left_at: Date; result: string; reason: string | null; label: string; pipeline_name: string }>(
      db(),
      `select h.left_at, h.result, h.reason, s.label, pl.name as pipeline_name
         from flow_history h join flow_tokens t on t.id = h.token_id join steps s on s.id = h.step_id join runs r on r.id = t.run_id join pipelines pl on pl.id = r.pipeline_id
        where t.contact_id = $1 and t.store_id = $2 order by h.left_at desc, h.id limit 30`,
      [id, storeUuid],
    ),
    maybeOne<{ s: string }>(db(), "select ng_contact_consent($1, 'marketing') as s", [id]),
    maybeOne<{ s: string }>(db(), "select ng_contact_consent($1, 'transactional') as s", [id]),
  ]);

  const paid = orders.filter((o) => o.paid_at);
  const dealLabel = (d: (typeof deals)[number]) => DEAL_KIND_LABEL[d.kind] ?? d.kind;
  const timeline: { at: string; type: string; text: string }[] = [];
  for (const o of orders) {
    timeline.push({ at: o.ordered_at.toISOString(), type: "order", text: `Order ${o.external_id} dibuat` });
    if (o.paid_at) timeline.push({ at: o.paid_at.toISOString(), type: "paid", text: `Order ${o.external_id} lunas` });
  }
  for (const k of consentRows) {
    timeline.push({ at: k.recorded_at.toISOString(), type: "consent", text: `Izin ${k.purpose === "marketing" ? "promosi" : "transaksional"} ${k.status === "revoked" ? "dicabut" : "diberikan"} (${k.source})` });
  }
  for (const h of stageHist) timeline.push({ at: h.changed_at.toISOString(), type: "stage", text: `Tahap peluang ${h.previous_stage ?? "baru"} → ${h.next_stage}${h.reason ? ` (${h.reason})` : ""}` });
  for (const h of flowHist) timeline.push({ at: h.left_at.toISOString(), type: "flow", text: `${h.pipeline_name}: ${h.label} → ${h.result}${h.reason ? ` (${reasonText(h.reason)})` : ""}` });
  for (const t of tasks) timeline.push({ at: t.created_at.toISOString(), type: "task", text: `Tugas "${t.title}" dibuat` });
  timeline.sort((a, b) => (a.at < b.at ? 1 : -1));

  return {
    contact: {
      id: c.id,
      name,
      initials: initialsOf(name),
      first_seen: c.first_seen.toISOString(),
      owner: c.owner_id ? { id: c.owner_id, name: c.owner_name } : null,
      identity_level: name === null ? "hidden" : name === c.display_name ? "full" : "masked",
    },
    identities: identities.map((i) => ({ kind: i.kind, label: KIND_LABEL[i.kind] ?? i.kind, verified: i.verified_at !== null })),
    consent: {
      marketing: (marketing?.s ?? "none") as "granted" | "revoked" | "none",
      transactional: (transactional?.s ?? "none") as "granted" | "revoked" | "none",
      history: consentRows.map((k) => ({ id: k.id, purpose: k.purpose, status: k.status, source: k.source, has_proof: k.has_proof, policy_version: k.policy_version, recorded_at: k.recorded_at.toISOString(), channel: KIND_LABEL[k.kind] ?? k.kind })),
    },
    purchases: {
      paid_orders: paid.length,
      total_spent: money(paid.reduce((s, o) => s + Number(o.goods_net), 0)),
      orders: orders.map((o) => ({ id: o.id, external_id: o.external_id, ordered_at: o.ordered_at.toISOString(), payment_status: o.payment_status, paid_at: o.paid_at?.toISOString() ?? null, total: money(o.invoice_total) })),
    },
    ownership: owned.map((p) => ({ product_id: p.product_id, name: p.name, sku: p.sku, via_bundle: p.via_bundle_id ? { id: p.via_bundle_id, name: p.via_name } : null, order_external_id: p.order_ext })),
    deals: deals.map((d) => ({
      id: d.id, kind: d.kind, kind_label: dealLabel(d), stage: d.stage, potential: money(d.potential), opened_at: d.opened_at.toISOString(), closed_at: d.closed_at?.toISOString() ?? null,
      loss_reason: d.loss_reason, pipeline: d.pipeline_name,
      // Order asal dipisahkan dari order hasil penawaran (PRD 10).
      origin_order: d.origin_ext, result_order: d.result_ext, result_paid: d.result_paid_at !== null, target_product: d.target_name,
      link: d.link_state ? { state: d.link_state, reason: d.link_reason, reason_text: d.link_reason ? LINK_REASON_TEXT[d.link_reason] : null, candidates: d.cand_ext ?? [] } : null,
      actual_value: d.actual_value,
    })),
    tags: tags.map((t) => t.name),
    tasks: tasks.map((t) => ({ id: t.id, title: t.title, kind: t.kind, status: t.status, due_at: t.due_at?.toISOString() ?? null, assignee: t.assignee_id ? { id: t.assignee_id, name: t.assignee_name } : null, note: t.note })),
    monitoring: tokens.map((t) => {
      const e = explain(t, t.pipeline_status === "paused");
      return {
        token_id: t.id, pipeline: t.pipeline_name, version: t.version, state: t.state, step: t.step_label, step_key: t.step_key, resume_at: t.resume_at?.toISOString() ?? null, reason_code: e.code, reason: e.text,
      };
    }),
    timeline: timeline.slice(0, 60),
  };
}

export const optOutSchema = z.object({ reason: z.string().trim().min(3, "isi alasan penghentian").max(300) });

/**
 * Hentikan pesan promosi (STOP/permintaan CS). Dalam satu transaksi: catat pencabutan izin untuk setiap identitas
 * (append-only), batalkan token alur yang masih bisa mengirim pesan, dan catat tugas berisi alasan. Respons hanya
 * mengembalikan "ok" setelah basis data mengonfirmasi izin dicabut (UI tidak boleh menampilkan sukses lokal).
 */
export async function optOutContact(ctx: AuthContext, rawId: string, input: z.output<typeof optOutSchema>) {
  if (!ctx.storeUuid) return demo.optOutContact(ctx, rawId, input);
  const storeUuid = requireStoreUuid(ctx);
  const id = parseId(rawId, "Kontak");
  await loadContact(db(), ctx, storeUuid, id);
  const now = await crmNow(storeUuid);
  return withTx(async (tx) => {
    await tx.query("select id from contacts where id = $1 and store_id = $2 for update", [id, storeUuid]);
    const ids = await rows<{ id: string }>(tx, "select id from identities where contact_id = $1", [id]);
    if (ids.length === 0) throw new CrmError(422, "NO_IDENTITY", "Kontak belum punya identitas tujuan, sehingga izin tidak dapat dicatat.");
    let revoked = 0;
    for (const i of ids) {
      const last = await maybeOne<{ status: string }>(tx, "select status from consent_log where identity_id = $1 and purpose = 'marketing' order by recorded_at desc, (status = 'revoked') desc, id limit 1", [i.id]);
      if (last?.status === "revoked") continue;
      await tx.query(
        "insert into consent_log (identity_id, purpose, status, source, proof_ref, policy_version, recorded_at) values ($1, 'marketing', 'revoked', 'cs_manual', $2, 'crm-1', $3)",
        [i.id, `optout:${ctx.user.id}:${now.toISOString()}`, now],
      );
      revoked++;
    }
    const cancelled = await cancelContactTokens(tx, storeUuid, id, "OPT_OUT", now);
    // P6: antrean pesan kontak ini (semua kampanye dan alur) dibatalkan dan nomornya diblokir lintas profil.
    const msgs = await blockContactDestinations(tx, storeUuid, id, "cs_manual", `optout:${ctx.user.id}:${now.toISOString()}`, now);
    await tx.query(
      "insert into tasks (store_id, contact_id, assignee_id, created_by, kind, title, note, status, completed_at) values ($1, $2, $3, $4, 'optout_note', 'Pesan dihentikan atas permintaan', $5, 'done', $6)",
      [storeUuid, id, ctx.user.id, ctx.user.id, input.reason, now],
    );
    await audit(tx, { action: "contact.opt_out", entity: "contact", entityId: id, storeUuid, actorId: ctx.user.id, reason: input.reason, after: { identities_revoked: revoked, tokens_cancelled: cancelled, messages_cancelled: msgs.cancelled } });
    await appendOutbox(tx, storeUuid, "contact", id);
    const state = await maybeOne<{ s: string }>(tx, "select ng_contact_consent($1, 'marketing') as s", [id]);
    return { ok: true, marketing_consent: (state?.s ?? "revoked") as "revoked", identities_revoked: revoked, tokens_cancelled: cancelled };
  });
}

export const tagSchema = z.object({ name: z.string().trim().toLowerCase().regex(TAG_PATTERN, "tag memakai huruf kecil, angka, -, _ atau : (maks 40)") });

export const tagImportSchema = z.object({ csv: z.string().min(1, "berkas kosong").max(TAG_CSV_MAX_BYTES, "berkas terlalu besar"), apply: z.boolean().default(false) });

/** Impor tag dari CSV (mis. kehadiran webinar). Tanpa `apply` hanya pratinjau; baris yang tidak cocok dilaporkan. */
export async function importTags(ctx: AuthContext, input: z.output<typeof tagImportSchema>) {
  if (!ctx.storeUuid) return demo.importTags(ctx, input);
  const storeUuid = requireStoreUuid(ctx);
  const { assignedOnly } = requireContactScope(ctx);
  const parsed = parseTagCsv(input.csv);
  if (!parsed.ok) throw new CrmError(422, "VALIDATION", parsed.error);
  return withTx(async (tx) => {
    const found = await rows<{ id: string; external_id: string | null; tags: string[] }>(
      tx,
      `select c.id, c.external_id, coalesce((select array_agg(t.name) from contact_tags t where t.contact_id = c.id), '{}') as tags
         from contacts c where c.store_id = $1 and (c.id::text = any($4::text[]) or c.external_id = any($2::text[])) and ($3::uuid is null or c.owner_id = $3)`,
      [storeUuid, parsed.rows.map((r) => r.contact), assignedOnly ? ctx.user.id : null, parsed.rows.map((r) => r.contact.toLowerCase())],
    );
    const byKey = new Map<string, { id: string; tags: ReadonlySet<string> }>();
    for (const c of found) {
      const hit = { id: c.id, tags: new Set(c.tags) };
      byKey.set(c.id, hit);
      if (c.external_id) byKey.set(c.external_id, hit);
    }
    const result = tagImportResult(parsed.rows, (key) => byKey.get(key) ?? null);
    if (input.apply && result.add.length) {
      for (const a of result.add) {
        await tx.query("insert into contact_tags (store_id, contact_id, name, assigned_by) values ($1, $2, $3, $4) on conflict (contact_id, name) do nothing", [storeUuid, a.contactId, a.tag, ctx.user.id]);
      }
      await audit(tx, { action: "contact.tag_import", entity: "contact", entityId: null, storeUuid, actorId: ctx.user.id, after: { added: result.add.length, unmatched: result.summary.unmatched_count } });
      await appendOutbox(tx, storeUuid, "contact", null);
    }
    return { applied: input.apply, ...result.summary };
  });
}

export async function setTag(ctx: AuthContext, rawId: string, name: string, op: "add" | "remove") {
  if (!ctx.storeUuid) return demo.setTag(rawId, name, op);
  const storeUuid = requireStoreUuid(ctx);
  const id = parseId(rawId, "Kontak");
  await loadContact(db(), ctx, storeUuid, id);
  return withTx(async (tx) => {
    if (op === "add") await tx.query("insert into contact_tags (store_id, contact_id, name, assigned_by) values ($1, $2, $3, $4) on conflict (contact_id, name) do nothing", [storeUuid, id, name, ctx.user.id]);
    else await tx.query("delete from contact_tags where contact_id = $1 and store_id = $2 and name = $3", [id, storeUuid, name]);
    await audit(tx, { action: `contact.tag_${op}`, entity: "contact", entityId: id, storeUuid, actorId: ctx.user.id, after: { tag: name } });
    await appendOutbox(tx, storeUuid, "contact", id);
    const t = await rows<{ name: string }>(tx, "select name from contact_tags where contact_id = $1 order by name", [id]);
    return { tags: t.map((x) => x.name) };
  });
}
