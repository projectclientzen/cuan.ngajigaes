// Rekonsiliasi Meta Ads (H02): bandingkan angka Ads Manager yang diinput pemilik dengan angka aplikasi,
// lalu simpan ke ad_reconciliations. Status matched/mismatch dipilih pemilik (reviewer); selisih yang
// belum dijelaskan ditolak (ERD 11.3: "Rekonsiliasi terselesaikan memerlukan reviewer dan bukti").
import { z } from "zod";
import type { Pool } from "pg";
import { decimalsEqual, sumDecimal } from "@/domain/meta";
import { audit } from "../audit";
import { appendOutbox } from "../db/outbox";
import { getPool } from "../db/pool";
import { maybeOne, rows, withTx, type Queryable } from "../db/tx";
import type { AuthContext } from "../auth";

export interface MetaReconciliationSource {
  list(ctx: AuthContext, input: ReconcileListInput): Promise<{ rows: AdReconciliationRow[]; total: number }>;
  create(ctx: AuthContext, input: ReconcileInput): Promise<ReconcileCreateResult>;
}

export interface ReconcileListInput {
  from: string;
  to: string;
  offset: number;
  limit: number;
}

export interface AdReconciliationRow {
  id: string;
  account_ext: string;
  account_name: string;
  from: string;
  to: string;
  currency: string;
  expected_spend: string;
  actual_spend: string;
  /** Selisih (actual − expected), desimal presisi sumber; "0" = tidak ada selisih. */
  difference: string;
  status: "pending_review" | "matched" | "mismatch";
  reviewer: string | null;
  reviewed_at: string | null;
  evidence_ref: string | null;
  discrepancies: number;
}

export type ReconcileInput =
  | { kind: "upsert"; account_ext: string; from: string; to: string; expected_spend: string; evidence_ref: string }
  | { kind: "review"; id: string; outcome: "matched" | "mismatch"; explanation: string };

export type ReconcileCreateResult =
  | { ok: true; row: AdReconciliationRow; created: boolean }
  | { ok: false; code: "OUT_OF_SCOPE" | "ACCOUNT_NOT_FOUND" | "NOT_FOUND" | "NOT_PENDING" | "UNEXPLAINED_MISMATCH"; message: string };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DEC_RE = /^\d+(\.\d{1,4})?$/;
const EXT_RE = /^\d+$/;

interface ReconcileRow {
  id: string;
  account_ext: string;
  account_name: string;
  from: string;
  to: string;
  currency: string;
  expected_spend: string;
  actual_spend: string;
  status: AdReconciliationRow["status"];
  reviewer_id: string | null;
  evidence_ref: string | null;
  reviewed_at: string | null;
  reviewer?: string | null;
}

/** UUID toko sesi. Konteks tanpa UUID (tes builder di atas DB uji) dipetakan dari kode toko, bukan input. */
async function storeOf(ctx: AuthContext, q: Queryable): Promise<string> {
  if (ctx.storeUuid) return ctx.storeUuid;
  const r = await maybeOne<{ id: string }>(q, "select id::text from stores where code = $1 and status = 'active'", [ctx.storeId]);
  if (!r) throw new Error(`Toko tidak ditemukan: ${ctx.storeId}`);
  return r.id;
}

const ROW_SELECT = `select r.id::text, ac.account_ext, ac.name as account_name, to_char(r.starts_on, 'YYYY-MM-DD') as "from",
       to_char(r.ends_on, 'YYYY-MM-DD') as "to", r.currency, r.expected_spend::text as expected_spend,
       r.actual_spend::text as actual_spend, r.status, r.reviewer_id::text, r.evidence_ref,
       to_char(r.reviewed_at, 'YYYY-MM-DD"T"HH24:MI:SS') as reviewed_at,
       jsonb_array_length(r.discrepancies) as discrepancies`;

function toRow(r: ReconcileRow & { discrepancies: string }): AdReconciliationRow {
  const expected = sumDecimal([r.expected_spend]);
  const actual = sumDecimal([r.actual_spend]);
  return {
    id: r.id,
    account_ext: r.account_ext,
    account_name: r.account_name,
    from: r.from,
    to: r.to,
    currency: r.currency,
    expected_spend: expected,
    actual_spend: actual,
    difference: sumDecimal([actual, "-" + expected]),
    status: r.status,
    reviewer: r.reviewer ?? null,
    reviewed_at: r.reviewed_at,
    evidence_ref: r.evidence_ref,
    discrepancies: Number(r.discrepancies),
  };
}

export function createMetaReconciliationSource(opts: { db?: () => Pool } = {}): MetaReconciliationSource {
  const db = (): Pool => (opts.db ? opts.db() : getPool());

  async function list(ctx: AuthContext, input: ReconcileListInput): Promise<{ rows: AdReconciliationRow[]; total: number }> {
    const store = await storeOf(ctx, db());
    const listRows = await rows<ReconcileRow & { discrepancies: string }>(
      db(),
      `${ROW_SELECT},
        (select u.display_name from users u where u.id = r.reviewer_id) as reviewer
        from ad_reconciliations r
        join ad_accounts ac on ac.id = r.account_id
        join ad_store_links l on l.account_id = ac.id and l.store_id = $1
       where r.starts_on >= $2::date and r.ends_on <= $3::date
       order by r.ends_on desc, r.created_at desc, r.id
       limit $4 offset $5`,
      [store, input.from, input.to, input.limit, input.offset],
    );
    const total = Number(
      (await maybeOne<{ n: string }>(
        db(),
        `select count(*)::text as n from ad_reconciliations r
          join ad_store_links l on l.account_id = r.account_id and l.store_id = $1
         where r.starts_on >= $2::date and r.ends_on <= $3::date`,
        [store, input.from, input.to],
      ))?.n ?? "0",
    );
    return { rows: listRows.map(toRow), total };
  }

  async function create(ctx: AuthContext, input: ReconcileInput): Promise<ReconcileCreateResult> {
    const store = await storeOf(ctx, db());
    return withTx(async (tx) => {
      if (input.kind === "upsert") {
        if (!EXT_RE.test(input.account_ext)) return { ok: false as const, code: "ACCOUNT_NOT_FOUND" as const, message: "account_ext harus digit." };
        if (!DATE_RE.test(input.from) || !DATE_RE.test(input.to) || input.from > input.to) {
          return { ok: false as const, code: "OUT_OF_SCOPE" as const, message: "Rentang tanggal tidak valid." };
        }
        if (!DEC_RE.test(input.expected_spend)) {
          return { ok: false as const, code: "OUT_OF_SCOPE" as const, message: "expected_spend harus desimal tanpa pemisah ribuan." };
        }
        const expected = input.expected_spend;
        const acc = await maybeOne<{ id: string; account_ext: string; currency: string }>(
          tx,
          `select ac.id::text, ac.account_ext, ac.currency from ad_accounts ac
            join ad_store_links l on l.account_id = ac.id and l.store_id = $1
           where ac.account_ext = $2`,
          [store, input.account_ext],
        );
        if (!acc) return { ok: false as const, code: "ACCOUNT_NOT_FOUND" as const, message: "Akun iklan tidak ditemukan pada toko ini." };

        const actual = await maybeOne<{ actual: string }>(
          tx,
          `select coalesce(sum(i.spend), 0)::text as actual from ad_insights i where i.account_id = $1 and i.report_date between $2::date and $3::date`,
          [acc.id, input.from, input.to],
        );
        const actualSpend = actual?.actual ?? "0";
        const diff = sumDecimal([actualSpend, "-" + expected]);

        // Satu rekonsiliasi per akun+rentang: pemilik memperbarui input Ads Manager tanpa menumpuk baris.
        const rec = await maybeOne<{ id: string; created: boolean }>(
          tx,
          `insert into ad_reconciliations (account_id, starts_on, ends_on, currency, expected_spend, actual_spend, evidence_ref)
           values ($1, $2::date, $3::date, $4, $5, $6, $7)
           on conflict (account_id, starts_on, ends_on) do update set
             expected_spend = excluded.expected_spend, actual_spend = excluded.actual_spend,
             evidence_ref = excluded.evidence_ref, status = 'pending_review',
             reviewer_id = null, reviewed_at = null, discrepancies = '[]'::jsonb
           returning id::text, (xmax = 0) as created`,
          [acc.id, input.from, input.to, acc.currency, expected, actualSpend, input.evidence_ref],
        );
        if (!rec) return { ok: false as const, code: "ACCOUNT_NOT_FOUND" as const, message: "Gagal menyimpan rekonsiliasi." };
        if (!decimalsEqual(diff, "0")) {
          await tx.query(
            `update ad_reconciliations set discrepancies = jsonb_build_array(jsonb_build_object('kind','spend_diff','expected',to_jsonb($2::text),'actual',to_jsonb($3::text),'difference',to_jsonb($4::text))) where id = $1`,
            [rec.id, expected, actualSpend, diff],
          );
        }
        await audit(tx, {
          action: "meta.reconcile.upsert",
          entity: "ad_reconciliation",
          entityId: rec.id,
          storeUuid: store,
          actorId: ctx.user.id,
          reason: input.evidence_ref,
          after: { from: input.from, to: input.to, expected_spend: expected, actual_spend: actualSpend, difference: diff },
        });
        await appendOutbox(tx, store, "ad", rec.id);
        const row = await maybeOne<ReconcileRow & { discrepancies: string }>(
          tx,
          `${ROW_SELECT}, (select u.display_name from users u where u.id = r.reviewer_id) as reviewer
            from ad_reconciliations r join ad_accounts ac on ac.id = r.account_id where r.id = $1`,
          [rec.id],
        );
        return { ok: true as const, row: toRow(row!), created: rec.created };
      }

      // review: pemilik memutuskan matched/mismatch dengan penjelasan wajib bila mismatch.
      if (!/^[0-9a-f-]{36}$/.test(input.id)) return { ok: false as const, code: "NOT_FOUND" as const, message: "Rekonsiliasi tidak ditemukan." };
      const r = await maybeOne<ReconcileRow & { discrepancies: string }>(
        tx,
        `select r.id::text, ac.account_ext, ac.name as account_name, to_char(r.starts_on, 'YYYY-MM-DD') as "from",
                to_char(r.ends_on, 'YYYY-MM-DD') as "to", r.currency, r.expected_spend::text as expected_spend,
                r.actual_spend::text as actual_spend, r.status, r.reviewer_id::text, r.evidence_ref,
                to_char(r.reviewed_at, 'YYYY-MM-DD"T"HH24:MI:SS') as reviewed_at,
                jsonb_array_length(r.discrepancies) as discrepancies,
                (select u.display_name from users u where u.id = r.reviewer_id) as reviewer
           from ad_reconciliations r
           join ad_accounts ac on ac.id = r.account_id
           join ad_store_links l on l.account_id = ac.id and l.store_id = $2
          where r.id = $1 for update`,
        [input.id, store],
      );
      if (!r) return { ok: false as const, code: "NOT_FOUND" as const, message: "Rekonsiliasi tidak ditemukan." };
      if (r.status !== "pending_review") return { ok: false as const, code: "NOT_PENDING" as const, message: "Rekonsiliasi sudah ditinjau." };

      const diff = sumDecimal([r.actual_spend, "-" + r.expected_spend]);
      const hasDiff = !decimalsEqual(diff, "0");
      if (input.outcome === "mismatch") {
        if (!input.explanation.trim()) {
          return { ok: false as const, code: "UNEXPLAINED_MISMATCH" as const, message: "Selisih wajib punya penjelasan." };
        }
        if (!hasDiff) {
          return { ok: false as const, code: "UNEXPLAINED_MISMATCH" as const, message: "Tidak ada selisih: hasil harus “cocok”." };
        }
      } else if (hasDiff) {
        return { ok: false as const, code: "UNEXPLAINED_MISMATCH" as const, message: "Masih ada selisih yang belum dijelaskan; hasil tidak boleh “cocok”." };
      }

      await tx.query("update ad_reconciliations set status = $2, reviewer_id = $3, reviewed_at = $4 where id = $1", [input.id, input.outcome, ctx.user.id, new Date()]);
      if (input.outcome === "mismatch") {
        await tx.query(
          "update ad_reconciliations set discrepancies = jsonb_set(discrepancies, '{0,explanation}', to_jsonb($2::text)) where id = $1",
          [input.id, input.explanation.trim()],
        );
      }
      await audit(tx, {
        action: "meta.reconcile.review",
        entity: "ad_reconciliation",
        entityId: input.id,
        storeUuid: store,
        actorId: ctx.user.id,
        reason: input.outcome === "mismatch" ? input.explanation : "selisih nihil",
        after: { outcome: input.outcome, difference: diff },
      });
      await appendOutbox(tx, store, "ad", input.id);

      const fresh = await maybeOne<ReconcileRow & { discrepancies: string }>(
        tx,
        `${ROW_SELECT}, (select u.display_name from users u where u.id = r.reviewer_id) as reviewer
          from ad_reconciliations r join ad_accounts ac on ac.id = r.account_id where r.id = $1`,
        [input.id],
      );
      return { ok: true as const, row: toRow(fresh!), created: false };
    }, db());
  }

  return { list, create };
}

let src: MetaReconciliationSource | undefined;
export function getMetaReconciliationSource(): MetaReconciliationSource {
  if (src) return src;
  src = createMetaReconciliationSource();
  return src;
}

/** Skema validasi dipakai oleh rute HTTP. */
export const reconcileRequestSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("upsert"),
    account_ext: z.string().regex(EXT_RE, "account_ext harus digit tanpa awalan act_"),
    from: z.string().regex(DATE_RE, "from harus YYYY-MM-DD"),
    to: z.string().regex(DATE_RE, "to harus YYYY-MM-DD"),
    expected_spend: z.string().regex(DEC_RE, "expected_spend harus desimal tanpa pemisah ribuan"),
    evidence_ref: z.string().trim().min(3, "evidence_ref minimal 3 karakter").max(200),
  }),
  z.object({
    kind: z.literal("review"),
    id: z.string().regex(/^[0-9a-f-]{36}$/, "id rekonsiliasi tidak valid"),
    outcome: z.enum(["matched", "mismatch"]),
    explanation: z.string().trim().max(500).default(""),
  }),
]);
