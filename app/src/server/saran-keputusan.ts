// Penyimpanan catatan keputusan iklan (internal). Dua penyimpanan dengan kontrak sama:
//  - PostgreSQL (sesi bertoko UUID): tabel ad_decisions append-only, satu transaksi dengan audit dan outbox.
//  - Demo: memori proses lewat demo-state.
// Tidak ada jalur ke platform iklan: modul ini hanya menulis catatan.
import { randomUUID } from "node:crypto";
import type { DecisionChoice, DecisionRecord } from "@/types/api";
import { audit } from "./audit";
import type { AuthContext } from "./auth";
import { appendOutbox } from "./db/outbox";
import { getPool } from "./db/pool";
import { maybeOne, rows, withTx } from "./db/tx";
import { addDecision, demoState } from "./demo-state";
import { getClock } from "./dataset";
import { getEnv } from "./env";
import { loadMetaConfig } from "./meta/config";
import { createAdsReader } from "./repo/postgres-ads";

export interface NewDecision {
  adLabel: string;
  choice: DecisionChoice;
  reason: string;
  reviewAt: string | null;
  pic: { id: string; name: string } | null;
  applied: boolean;
  suggestion: { key: string; action: string; ruleVersion: string; snapshot: unknown } | null;
  decidedAt: string; // ISO WIB dari jam aplikasi
}

export type RecordOutcome = { kind: "created" | "replay"; record: DecisionRecord } | { kind: "conflict" };

export interface DecisionStore {
  /** Cari catatan dengan kunci idempotensi yang sama. null = belum ada. */
  findIdem(ctx: AuthContext, idem: { key: string; hash: string }): Promise<{ kind: "replay"; record: DecisionRecord } | { kind: "conflict" } | null>;
  record(ctx: AuthContext, d: NewDecision, idem: { key: string; hash: string }): Promise<RecordOutcome>;
  latest(ctx: AuthContext, adLabel: string): Promise<DecisionRecord | null>;
  history(ctx: AuthContext, adLabel: string, limit: number): Promise<DecisionRecord[]>;
  /** Waktu (ms epoch) keputusan "sudah dilaksanakan" terbaru per iklan. */
  appliedAt(ctx: AuthContext): Promise<Map<string, number>>;
}

interface Row {
  id: string;
  ad_label: string;
  choice: DecisionChoice;
  reason: string;
  review_at: string | null;
  decided_by_name: string;
  decided_at: Date;
  suggestion_key: string | null;
  rule_version: string | null;
  suggested_action: string | null;
  pic_name: string | null;
  applied: boolean;
}

const WIB = 7 * 3_600_000;
const wibIso = (d: Date): string => new Date(d.getTime() + WIB).toISOString().slice(0, 19) + "+07:00";

const toRecord = (r: Row): DecisionRecord => ({
  id: "DEC-" + r.id.slice(0, 8).toUpperCase(),
  ad_id: r.ad_label,
  choice: r.choice,
  reason: r.reason,
  review_at: r.review_at,
  decided_by: r.decided_by_name,
  decided_at: wibIso(r.decided_at),
  suggestion_key: r.suggestion_key,
  rule_version: r.rule_version,
  suggested_action: r.suggested_action,
  pic: r.pic_name,
  applied: r.applied,
});

const SELECT = `select d.id::text, d.ad_label, d.choice, d.reason, to_char(d.review_at, 'YYYY-MM-DD') as review_at,
       u.display_name as decided_by_name, d.decided_at, d.suggestion_key, d.rule_version,
       d.suggestion ->> 'action' as suggested_action, p.display_name as pic_name, d.applied
  from ad_decisions d join users u on u.id = d.decided_by left join users p on p.id = d.pic_id`;

const pgStore: DecisionStore = {
  async findIdem(ctx, idem) {
    const prior = await maybeOne<Row & { payload_hash: string }>(
      getPool(),
      `${SELECT.replace("d.applied", "d.applied, d.payload_hash")} where d.store_id = $1 and d.decided_by = $2 and d.idem_key = $3`,
      [ctx.storeUuid, ctx.user.id, idem.key],
    );
    if (!prior) return null;
    return prior.payload_hash === idem.hash ? { kind: "replay", record: toRecord(prior) } : { kind: "conflict" };
  },
  async record(ctx, d, idem) {
    const storeUuid = ctx.storeUuid!;
    return withTx(async (tx) => {
      const prior = await maybeOne<Row & { payload_hash: string }>(
        tx,
        `${SELECT.replace("d.applied", "d.applied, d.payload_hash")} where d.store_id = $1 and d.decided_by = $2 and d.idem_key = $3`,
        [storeUuid, ctx.user.id, idem.key],
      );
      if (prior) return prior.payload_hash === idem.hash ? { kind: "replay" as const, record: toRecord(prior) } : { kind: "conflict" as const };
      // Kunci asing ke iklan bila ada akun Meta tersinkron; kosong di live (menunggu validasi) atau toko tanpa akun.
      const adIds =
        getEnv().mode === "live"
          ? []
          : await createAdsReader({ db: () => tx, now: () => getClock().now(), staleAfterMinutes: loadMetaConfig().staleAfterMinutes }).adIds(storeUuid);
      const idx = Number(d.adLabel.slice(3)) - 1;
      const id = randomUUID();
      await tx.query(
        `insert into ad_decisions (id, store_id, ad_id, ad_label, suggestion_key, suggestion, rule_version, choice, reason, pic_id, review_at, applied, decided_by, decided_at, idem_key, payload_hash)
         values ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
        [
          id,
          storeUuid,
          adIds[idx] ?? null,
          d.adLabel,
          d.suggestion?.key ?? null,
          d.suggestion ? JSON.stringify({ action: d.suggestion.action, ...(d.suggestion.snapshot as object) }) : null,
          d.suggestion?.ruleVersion ?? null,
          d.choice,
          d.reason,
          d.pic?.id ?? null,
          d.reviewAt ? d.reviewAt.slice(0, 10) : null,
          d.applied,
          ctx.user.id,
          new Date(d.decidedAt),
          idem.key,
          idem.hash,
        ],
      );
      await appendOutbox(tx, storeUuid, "decision", id);
      await audit(tx, {
        action: "decision.record",
        entity: "ad_decision",
        entityId: id,
        storeUuid,
        actorId: ctx.user.id,
        after: { ad: d.adLabel, choice: d.choice, applied: d.applied, suggested: d.suggestion?.action ?? null, rule: d.suggestion?.ruleVersion ?? null },
      });
      const row = await maybeOne<Row>(tx, `${SELECT} where d.id = $1`, [id]);
      return { kind: "created" as const, record: toRecord(row!) };
    });
  },
  async latest(ctx, adLabel) {
    return (await pgStore.history(ctx, adLabel, 1))[0] ?? null;
  },
  async history(ctx, adLabel, limit) {
    const r = await rows<Row>(getPool(), `${SELECT} where d.store_id = $1 and d.ad_label = $2 order by d.decided_at desc, d.id desc limit $3`, [ctx.storeUuid, adLabel, limit]);
    return r.map(toRecord);
  },
  async appliedAt(ctx) {
    const r = await rows<{ ad_label: string; at: Date }>(
      getPool(),
      "select ad_label, max(decided_at) as at from ad_decisions where store_id = $1 and applied group by ad_label",
      [ctx.storeUuid],
    );
    return new Map(r.map((x) => [x.ad_label, x.at.getTime()]));
  },
};

const memoryStore: DecisionStore = {
  async findIdem(ctx, idem) {
    const st = await demoState(ctx.storeId);
    const prior = st.idempotency.get(`decision|${ctx.user.id}|${ctx.storeId}|${idem.key}`);
    if (!prior) return null;
    return prior.hash === idem.hash ? { kind: "replay", record: prior.body as DecisionRecord } : { kind: "conflict" };
  },
  async record(ctx, d, idem) {
    const st = await demoState(ctx.storeId);
    const k = `decision|${ctx.user.id}|${ctx.storeId}|${idem.key}`;
    const prior = st.idempotency.get(k);
    if (prior) return prior.hash === idem.hash ? { kind: "replay", record: prior.body as DecisionRecord } : { kind: "conflict" };
    const rec = addDecision(st, {
      ad_id: d.adLabel,
      choice: d.choice,
      reason: d.reason,
      review_at: d.reviewAt,
      decided_by: ctx.user.name,
      decided_at: d.decidedAt,
      suggestion_key: d.suggestion?.key ?? null,
      rule_version: d.suggestion?.ruleVersion ?? null,
      suggested_action: d.suggestion?.action ?? null,
      pic: d.pic?.name ?? null,
      applied: d.applied,
    });
    st.idempotency.set(k, { hash: idem.hash, status: 201, body: rec });
    return { kind: "created", record: rec };
  },
  async latest(ctx, adLabel) {
    return (await memoryStore.history(ctx, adLabel, 1))[0] ?? null;
  },
  async history(ctx, adLabel, limit) {
    const st = await demoState(ctx.storeId);
    return st.decisions.filter((x) => x.ad_id === adLabel).slice(-limit).reverse();
  },
  async appliedAt(ctx) {
    const st = await demoState(ctx.storeId);
    const out = new Map<string, number>();
    for (const x of st.decisions) if (x.applied) out.set(x.ad_id, Math.max(out.get(x.ad_id) ?? 0, Date.parse(x.decided_at)));
    return out;
  },
};

export const getDecisionStore = (ctx: AuthContext): DecisionStore => (ctx.storeUuid ? pgStore : memoryStore);
