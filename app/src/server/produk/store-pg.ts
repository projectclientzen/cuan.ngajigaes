// Store PostgreSQL untuk mode test/live. Setiap kueri dibatasi store_id hasil sesi; produk bersifat global
// sehingga akses ke produk selalu lewat product_map toko. Penulisan dalam satu transaksi dengan audit dan outbox.
import { adApiId, parseAdId } from "@/domain/ads";
import { DEFAULT_MIN_EVIDENCE, isOpen, nextExperimentCode, type ExperimentInput, type ExperimentRecord, type MaterialMeta, type ProductMeta, type StoredSalesStatus } from "@/domain/produk";
import { toWibIso } from "@/domain/metrics";
import type { ExperimentKind, ExperimentStatus, ExperimentVerdict } from "@/types/produk";
import { audit } from "../audit";
import { getPool } from "../db/pool";
import { appendOutbox } from "../db/outbox";
import { maybeOne, pgCode, rows, toSafeInt, withTx, type Queryable } from "../db/tx";
import { getClock } from "../dataset";
import { getEnv } from "../env";
import { loadMetaConfig } from "../meta/config";
import { createAdsReader } from "../repo/postgres-ads";
import type { ProdukStore, Saved, StoreRef, UnmappedRow } from "./store";

/** UUID iklan toko urut ID API. Kosong di live (iklan menunggu validasi Meta) dan untuk toko tanpa akun iklan. */
async function adUuids(q: Queryable, storeUuid: string): Promise<string[]> {
  if (getEnv().mode === "live") return [];
  return createAdsReader({ db: () => q, now: () => getClock().now(), staleAfterMinutes: loadMetaConfig().staleAfterMinutes }).adIds(storeUuid);
}

const NATURAL = (col: string) => `length(coalesce(${col}, '')), ${col}`;

class Abort extends Error {
  constructor(public readonly reason: Extract<Saved<never>, { ok: false }>["reason"], public readonly detail?: string) {
    super(reason);
  }
}

function needUuid(s: StoreRef): string {
  if (!s.uuid) throw new Error("Store PostgreSQL membutuhkan UUID toko.");
  return s.uuid;
}

interface ProductRowDb {
  id: string;
  sku: string;
  readiness: "draft" | "ready";
  sales_status: StoredSalesStatus;
  checklist: Record<string, boolean>;
  owner_id: string | null;
  revision: number;
  synced_at: Date | null;
  missing_at: Date | null;
}

async function loadProducts(q: Queryable, storeUuid: string): Promise<{ metas: ProductMeta[]; uuidByIndex: Map<number, string>; indexByUuid: Map<string, number> }> {
  const list = await rows<ProductRowDb>(
    q,
    `select p.id, p.sku, p.readiness, p.sales_status, p.checklist, p.owner_id, p.revision, pm.synced_at, pm.missing_at
       from product_map pm join products p on p.id = pm.product_id
      where pm.store_id = $1
      order by ${NATURAL("pm.external_variant_id")}`,
    [storeUuid],
  );
  const indexByUuid = new Map(list.map((p, i) => [p.id, i]));
  const uuidByIndex = new Map(list.map((p, i) => [i, p.id]));
  const lines = list.length
    ? await rows<{ bundle_id: string; component_id: string; quantity: number }>(
        q,
        "select bundle_id, component_id, quantity from bundle_lines where bundle_id = any($1::uuid[]) order by created_at, component_id",
        [list.map((p) => p.id)],
      )
    : [];
  const metas = list.map<ProductMeta>((p, i) => ({
    index: i,
    key: p.id,
    sku: p.sku,
    readiness: p.readiness,
    salesStatus: p.sales_status,
    checklist: p.checklist ?? {},
    ownerId: p.owner_id,
    revision: p.revision,
    missingInScalev: p.missing_at !== null,
    syncedAt: p.synced_at ? toWibIso(p.synced_at) : null,
    bundle: lines
      .filter((l) => l.bundle_id === p.id && indexByUuid.has(l.component_id))
      .map((l) => ({ componentIndex: indexByUuid.get(l.component_id)!, quantity: l.quantity })),
  }));
  return { metas, uuidByIndex, indexByUuid };
}

interface ExpRowDb {
  id: string;
  code: string;
  product_id: string;
  owner_id: string | null;
  title: string;
  hypothesis: string;
  variable: string;
  kind: ExperimentKind;
  status: ExperimentStatus;
  starts_on: string | null;
  ends_on: string | null;
  spend_cap: string;
  loss_limit: string;
  target_cpa: string | null;
  capacity: number | null;
  min_evidence: { min_orders?: number; min_days?: number };
  verdict: ExperimentVerdict | null;
  verdict_reason: string | null;
  verdict_by: string | null;
  verdict_at: Date | null;
  review_on: string | null;
  review_note: string | null;
  revision: number;
  created_at: Date;
  updated_at: Date;
}

const EXP_COLS = `e.id, e.code, e.product_id, e.owner_id, e.title, e.hypothesis, e.variable, e.kind, e.status,
  to_char(e.starts_on, 'YYYY-MM-DD') as starts_on, to_char(e.ends_on, 'YYYY-MM-DD') as ends_on,
  e.spend_cap::text, e.loss_limit::text, e.target_cpa::text, e.capacity, e.min_evidence, e.verdict, e.verdict_reason,
  e.verdict_by, e.verdict_at, to_char(e.review_on, 'YYYY-MM-DD') as review_on, e.review_note, e.revision, e.created_at, e.updated_at`;

async function loadExperiments(q: Queryable, storeUuid: string, code: string | null, forUpdate = false): Promise<ExperimentRecord[]> {
  const { indexByUuid } = await loadProducts(q, storeUuid);
  const list = await rows<ExpRowDb>(
    q,
    `select ${EXP_COLS} from experiments e where e.store_id = $1 ${code ? "and e.code = $2" : ""} order by e.code ${forUpdate ? "for update" : ""}`,
    code ? [storeUuid, code] : [storeUuid],
  );
  if (list.length === 0) return [];
  const ids = list.map((e) => e.id);
  const mats = await rows<{ id: string; experiment_id: string; arm: "control" | "variant"; label: string; ad_ref: string | null; ad_id: string | null; note: string | null }>(
    q,
    "select id, experiment_id, arm, label, ad_ref, ad_id::text, note from experiment_materials where experiment_id = any($1::uuid[]) order by created_at, label",
    [ids],
  );
  // Identitas iklan = ad_id (kunci asing ke ads). ID tampilan AD-### diturunkan dari urutan daftar iklan sekarang.
  const adList = mats.some((m) => m.ad_id) ? await adUuids(q, storeUuid) : [];
  const adRefOf = (m: { ad_id: string | null; ad_ref: string | null }): string | null => {
    if (m.ad_id) {
      const i = adList.indexOf(m.ad_id);
      if (i >= 0) return adApiId(i);
    }
    return m.ad_ref;
  };
  const decs = await rows<{ id: string; experiment_id: string; verdict: ExperimentVerdict; reason: string; review_on: string | null; name: string | null; decided_at: Date }>(
    q,
    `select d.id, d.experiment_id, d.verdict, d.reason, to_char(d.review_on, 'YYYY-MM-DD') as review_on,
            u.display_name as name, d.decided_at
       from experiment_decisions d left join users u on u.id = d.decided_by
      where d.experiment_id = any($1::uuid[]) order by d.decided_at, d.id`,
    [ids],
  );
  return list.map<ExperimentRecord>((e) => ({
    code: e.code,
    productIndex: indexByUuid.get(e.product_id) ?? -1,
    ownerId: e.owner_id,
    title: e.title,
    hypothesis: e.hypothesis,
    variable: e.variable,
    kind: e.kind,
    status: e.status,
    startsOn: e.starts_on,
    endsOn: e.ends_on,
    spendCap: toSafeInt(e.spend_cap),
    lossLimit: toSafeInt(e.loss_limit),
    targetCpa: e.target_cpa === null ? null : toSafeInt(e.target_cpa),
    capacity: e.capacity,
    minEvidence: { min_orders: e.min_evidence.min_orders ?? DEFAULT_MIN_EVIDENCE.min_orders, min_days: e.min_evidence.min_days ?? DEFAULT_MIN_EVIDENCE.min_days },
    verdict: e.verdict,
    verdictReason: e.verdict_reason,
    verdictBy: e.verdict_by,
    verdictAt: e.verdict_at ? toWibIso(e.verdict_at) : null,
    reviewOn: e.review_on,
    reviewNote: e.review_note,
    revision: e.revision,
    createdAt: toWibIso(e.created_at),
    updatedAt: toWibIso(e.updated_at),
    materials: mats.filter((m) => m.experiment_id === e.id).map<MaterialMeta>((m) => ({ id: m.id, arm: m.arm, label: m.label, adRef: adRefOf(m), note: m.note })),
    decisions: decs
      .filter((d) => d.experiment_id === e.id)
      .map((d) => ({ id: d.id, verdict: d.verdict, reason: d.reason, reviewOn: d.review_on, decidedBy: d.name ?? "Pengguna", decidedAt: toWibIso(d.decided_at) })),
  }));
}

async function ownerOk(q: Queryable, storeUuid: string, ownerId: string | null): Promise<boolean> {
  if (ownerId === null) return true;
  const r = await maybeOne<{ ok: boolean }>(
    q,
    "select exists (select 1 from users u join access_grants g on g.user_id = u.id where u.id = $1 and u.active and g.store_id = $2) as ok",
    [ownerId, storeUuid],
  );
  return r?.ok === true;
}

const sameMaterials = (a: readonly MaterialMeta[], b: readonly MaterialMeta[]) =>
  JSON.stringify(a.map((m) => [m.arm, m.label, m.adRef, m.note])) === JSON.stringify(b.map((m) => [m.arm, m.label, m.adRef, m.note]));

async function insertMaterials(tx: Queryable, storeUuid: string, expId: string, mats: readonly Pick<MaterialMeta, "arm" | "label" | "adRef" | "note">[]): Promise<void> {
  const ads = mats.some((m) => m.adRef) ? await adUuids(tx, storeUuid) : [];
  for (const m of mats) {
    const idx = m.adRef ? parseAdId(m.adRef) : null;
    // ad_id = iklan nyata (FK); null hanya bila daftar iklan toko belum memuatnya (mis. mode live sebelum validasi).
    const adId = idx !== null ? (ads[idx] ?? null) : null;
    await tx.query(
      "insert into experiment_materials (store_id, experiment_id, arm, label, ad_ref, ad_id, note) values ($1, $2, $3, $4, $5, $6, $7)",
      [storeUuid, expId, m.arm, m.label.trim(), m.adRef, adId, m.note],
    );
  }
}

/** Ubah galat basis data yang kita kenali menjadi hasil terstruktur. */
function mapDbError(e: unknown): Saved<never> | null {
  if (e instanceof Abort) return { ok: false, reason: e.reason, detail: e.detail };
  const code = pgCode(e);
  if (code === "23P01") return { ok: false, reason: "ad_in_use" };
  if (code === "23514" && /siklus/i.test(String((e as Error).message))) return { ok: false, reason: "cycle" };
  return null;
}

export function createPgStore(): ProdukStore {
  const db = (): Queryable => getPool();

  return {
    async listProducts(s) {
      return (await loadProducts(db(), needUuid(s))).metas;
    },

    async saveProduct(s, next, expected, actor) {
      const storeUuid = needUuid(s);
      try {
        return await withTx(async (tx): Promise<Saved<ProductMeta>> => {
          const { metas, uuidByIndex } = await loadProducts(tx, storeUuid);
          const uuid = uuidByIndex.get(next.index);
          const before = metas[next.index];
          if (!uuid || !before) throw new Abort("not_found");
          if (!(await ownerOk(tx, storeUuid, next.ownerId))) throw new Abort("owner_invalid");
          const up = await maybeOne<{ revision: number }>(
            tx,
            `update products set readiness = $2, sales_status = $3, checklist = $4::jsonb, owner_id = $5, revision = revision + 1
              where id = $1 and revision = $6 returning revision`,
            [uuid, next.readiness, next.salesStatus, JSON.stringify(next.checklist), next.ownerId, expected],
          );
          if (!up) throw new Abort("conflict");
          await tx.query("delete from bundle_lines where bundle_id = $1", [uuid]);
          for (const l of next.bundle) {
            const comp = uuidByIndex.get(l.componentIndex);
            if (!comp) throw new Abort("unknown_product");
            await tx.query("insert into bundle_lines (bundle_id, component_id, quantity) values ($1, $2, $3)", [uuid, comp, l.quantity]);
          }
          await audit(tx, {
            action: "product.update",
            entity: "product",
            entityId: before.sku,
            storeUuid,
            actorId: actor.id,
            before: { readiness: before.readiness, sales_status: before.salesStatus, checklist: before.checklist, bundle: before.bundle, revision: before.revision },
            after: { readiness: next.readiness, sales_status: next.salesStatus, checklist: next.checklist, bundle: next.bundle, revision: up.revision },
          });
          await appendOutbox(tx, storeUuid, "product", before.sku);
          return { ok: true, value: { ...next, revision: up.revision } };
        });
      } catch (e) {
        const m = mapDbError(e);
        if (m) return m;
        throw e;
      }
    },

    async listExperiments(s) {
      return loadExperiments(db(), needUuid(s), null);
    },

    async getExperiment(s, code) {
      return (await loadExperiments(db(), needUuid(s), code))[0] ?? null;
    },

    async createExperiment(s, input: ExperimentInput, idem, actor) {
      const storeUuid = needUuid(s);
      try {
        return await withTx(async (tx): Promise<Saved<ExperimentRecord>> => {
          await tx.query("select pg_advisory_xact_lock(hashtext($1))", [`exp:${storeUuid}`]);
          const { uuidByIndex } = await loadProducts(tx, storeUuid);
          const productUuid = uuidByIndex.get(input.productIndex);
          if (!productUuid) throw new Abort("unknown_product");
          if (!(await ownerOk(tx, storeUuid, input.ownerId))) throw new Abort("owner_invalid");
          const prior = await maybeOne<{ code: string; idem_hash: string }>(
            tx,
            "select code, idem_hash from experiments where store_id = $1 and created_by = $2 and idem_key = $3",
            [storeUuid, actor.id, idem.key],
          );
          if (prior) {
            if (prior.idem_hash !== idem.hash) throw new Abort("idem_conflict");
            const e = (await loadExperiments(tx, storeUuid, prior.code))[0]!;
            return { ok: true, value: e, replay: true };
          }
          const codes = await rows<{ code: string }>(tx, "select code from experiments where store_id = $1", [storeUuid]);
          const code = nextExperimentCode(codes.map((c) => c.code));
          const ev = { ...DEFAULT_MIN_EVIDENCE, ...input.minEvidence };
          const ins = await maybeOne<{ id: string }>(
            tx,
            `insert into experiments (store_id, code, product_id, owner_id, title, hypothesis, variable, kind, starts_on, ends_on,
                                     spend_cap, loss_limit, target_cpa, capacity, min_evidence, review_on, created_by, idem_key, idem_hash)
             values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16,$17,$18,$19) returning id`,
            [storeUuid, code, productUuid, input.ownerId, input.title.trim(), input.hypothesis.trim(), input.variable.trim(), input.kind, input.startsOn, input.endsOn,
              input.spendCap, input.lossLimit, input.targetCpa, input.capacity, JSON.stringify(ev), input.reviewOn, actor.id, idem.key, idem.hash],
          );
          await insertMaterials(tx, storeUuid, ins!.id, input.materials);
          await audit(tx, { action: "experiment.create", entity: "experiment", entityId: code, storeUuid, actorId: actor.id, after: { code, status: "draft", spend_cap: input.spendCap, loss_limit: input.lossLimit } });
          await appendOutbox(tx, storeUuid, "product", code);
          return { ok: true, value: (await loadExperiments(tx, storeUuid, code))[0]! };
        });
      } catch (e) {
        const m = mapDbError(e);
        if (m) return m;
        throw e;
      }
    },

    async saveExperiment(s, next, expected, o) {
      const storeUuid = needUuid(s);
      try {
        return await withTx(async (tx): Promise<Saved<ExperimentRecord>> => {
          // Satu pintu per toko untuk reservasi dana: dua eksperimen yang dimulai bersamaan tidak bisa sama-sama lolos.
          await tx.query("select pg_advisory_xact_lock(hashtext($1))", [`exp:${storeUuid}`]);
          const cur = (await loadExperiments(tx, storeUuid, next.code, true))[0];
          if (!cur) throw new Abort("not_found");
          if (cur.revision !== expected) throw new Abort("conflict");
          if (!(await ownerOk(tx, storeUuid, next.ownerId))) throw new Abort("owner_invalid");
          if (isOpen(next.status) && !isOpen(cur.status)) {
            const r = await maybeOne<{ reserved: string }>(
              tx,
              "select coalesce(sum(spend_cap), 0)::text as reserved from experiments where store_id = $1 and status in ('running', 'paused') and code <> $2",
              [storeUuid, next.code],
            );
            if (toSafeInt(r?.reserved) + next.spendCap > o.budget) throw new Abort("funds");
          }
          const { uuidByIndex } = await loadProducts(tx, storeUuid);
          const productUuid = uuidByIndex.get(next.productIndex);
          if (!productUuid) throw new Abort("unknown_product");
          const up = await maybeOne<{ revision: number; id: string }>(
            tx,
            `update experiments set product_id = $2, owner_id = $3, title = $4, hypothesis = $5, variable = $6, kind = $7, status = $8,
                    starts_on = $9, ends_on = $10, spend_cap = $11, loss_limit = $12, target_cpa = $13, capacity = $14, min_evidence = $15::jsonb,
                    verdict = $16, verdict_reason = $17, verdict_by = $18, verdict_at = $19, review_on = $20, review_note = $21, revision = revision + 1
              where store_id = $1 and code = $22 and revision = $23 returning revision, id`,
            [storeUuid, productUuid, next.ownerId, next.title.trim(), next.hypothesis.trim(), next.variable.trim(), next.kind, next.status,
              next.startsOn, next.endsOn, next.spendCap, next.lossLimit, next.targetCpa, next.capacity, JSON.stringify(next.minEvidence),
              next.verdict, next.verdictReason, next.verdict ? o.actor.id : null, next.verdictAt, next.reviewOn, next.reviewNote, next.code, expected],
          );
          if (!up) throw new Abort("conflict");
          if (!sameMaterials(cur.materials, next.materials)) {
            await tx.query("delete from experiment_materials where experiment_id = $1", [up.id]);
            await insertMaterials(tx, storeUuid, up.id, next.materials);
          }
          const known = new Set(cur.decisions.map((d) => d.id));
          for (const d of next.decisions.filter((x) => !known.has(x.id))) {
            await tx.query(
              "insert into experiment_decisions (id, store_id, experiment_id, verdict, reason, review_on, decided_by, decided_at) values ($1, $2, $3, $4, $5, $6, $7, $8)",
              [d.id, storeUuid, up.id, d.verdict, d.reason, d.reviewOn, o.actor.id, d.decidedAt],
            );
          }
          await audit(tx, {
            action: cur.status === next.status ? "experiment.update" : `experiment.${next.status}`,
            entity: "experiment",
            entityId: next.code,
            storeUuid,
            actorId: o.actor.id,
            before: { status: cur.status, spend_cap: cur.spendCap, loss_limit: cur.lossLimit, revision: cur.revision },
            after: { status: next.status, spend_cap: next.spendCap, loss_limit: next.lossLimit, verdict: next.verdict, revision: up.revision },
            reason: next.verdictReason ?? next.reviewNote,
          });
          await appendOutbox(tx, storeUuid, "product", next.code);
          return { ok: true, value: (await loadExperiments(tx, storeUuid, next.code))[0]! };
        });
      } catch (e) {
        const m = mapDbError(e);
        if (m) return m;
        throw e;
      }
    },

    async listUnmapped(s): Promise<UnmappedRow[]> {
      const storeUuid = needUuid(s);
      const r = await rows<{ variant: string | null; lines: string; orders: string; qty: string; value: string; first: string; last: string }>(
        db(),
        `select oi.external_variant_id as variant, count(*)::text as lines, count(distinct oi.order_id)::text as orders,
                sum(oi.qty)::text as qty, sum(oi.line_net)::text as value,
                to_char(min(o.ordered_on), 'YYYY-MM-DD') as first, to_char(max(o.ordered_on), 'YYYY-MM-DD') as last
           from order_items oi join orders o on o.id = oi.order_id and o.store_id = oi.store_id
          where oi.store_id = $1 and oi.product_id is null and o.order_status <> 'draft'
          group by oi.external_variant_id
          order by sum(oi.line_net) desc, oi.external_variant_id nulls last`,
        [storeUuid],
      );
      return r.map((x) => ({ variant: x.variant, lines: toSafeInt(x.lines), orders: toSafeInt(x.orders), quantity: toSafeInt(x.qty), value: toSafeInt(x.value), first: x.first, last: x.last }));
    },

    async owners(s) {
      const r = await rows<{ id: string; name: string }>(
        db(),
        `select u.id, u.display_name as name from users u
          where u.active and exists (select 1 from access_grants g where g.user_id = u.id and g.store_id = $1)
          order by u.display_name`,
        [needUuid(s)],
      );
      return r;
    },

    async userNames(ids) {
      const m = new Map<string, string>();
      const uuids = ids.filter((i) => /^[0-9a-f-]{36}$/i.test(i));
      if (uuids.length === 0) return m;
      for (const r of await rows<{ id: string; name: string }>(db(), "select id, display_name as name from users where id = any($1::uuid[])", [uuids])) m.set(r.id, r.name);
      return m;
    },
  };
}
