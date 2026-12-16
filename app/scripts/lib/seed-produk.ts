// Seed P3: cek kesiapan, PIC, bundel dan eksperimen (data sintetis yang sama dengan store memori mode demo).
import type { Client } from "pg";
import { DEFAULT_MIN_EVIDENCE } from "../../src/domain/produk";
import { SEED_CHECKLIST, SEED_EXPERIMENTS, SEED_EXPERIMENTS_B, SEED_PRODUCTS, type SeedExperiment } from "../../src/demo/produk-seed";
import { uuidv5 } from "./uuid";

const STORE_B = "store-b";

export interface SeedProdukCtx {
  storeId: (code: string) => string;
  prodId: (code: string, index: number) => string;
  userId: (key: string) => string;
  productCounts: Record<string, number>;
}

async function insertExperiments(c: Client, ctx: SeedProdukCtx, code: string, list: readonly SeedExperiment[]): Promise<void> {
  const sid = ctx.storeId(code);
  for (const [n, s] of list.entries()) {
    const expCode = `EXP-${String(n + 1).padStart(3, "0")}`;
    const id = uuidv5(`experiment:${code}:${expCode}`);
    const i = s.input;
    const v = s.verdict;
    const ev = { ...DEFAULT_MIN_EVIDENCE, ...i.minEvidence };
    await c.query(
      `insert into experiments (id, store_id, code, product_id, owner_id, title, hypothesis, variable, kind, status, starts_on, ends_on,
                                spend_cap, loss_limit, target_cpa, capacity, min_evidence, verdict, verdict_reason, verdict_by, verdict_at, review_on)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::jsonb,$18,$19,$20,$21,$22)`,
      [id, sid, expCode, ctx.prodId(code, i.productIndex), s.owner ? ctx.userId(s.owner) : null, i.title, i.hypothesis, i.variable, i.kind, s.status, i.startsOn, i.endsOn,
        i.spendCap, i.lossLimit, i.targetCpa, i.capacity, JSON.stringify(ev), v?.verdict ?? null, v?.reason ?? null, v ? ctx.userId("owner") : null, v?.at ?? null, i.reviewOn],
    );
    for (const m of i.materials) {
      await c.query("insert into experiment_materials (store_id, experiment_id, arm, label, ad_ref, note) values ($1,$2,$3,$4,$5,$6)", [sid, id, m.arm, m.label, m.adRef, m.note]);
    }
    if (v) {
      await c.query(
        "insert into experiment_decisions (id, store_id, experiment_id, verdict, reason, review_on, decided_by, decided_at) values ($1,$2,$3,$4,$5,$6,$7,$8)",
        [uuidv5(`decision:${code}:${expCode}`), sid, id, v.verdict, v.reason, v.reviewOn, ctx.userId("owner"), v.at],
      );
    }
  }
}

/** Dipanggil di dalam transaksi seed, setelah produk, pengguna dan order terisi. */
export async function seedProduk(c: Client, ctx: SeedProdukCtx, storeCodes: readonly string[]): Promise<void> {
  for (const code of storeCodes) {
    const n = ctx.productCounts[code] ?? 0;
    for (let idx = 0; idx < n; idx++) {
      const seed = code === STORE_B ? undefined : SEED_PRODUCTS[idx];
      await c.query("update products set checklist = $2::jsonb, owner_id = $3 where id = $1", [ctx.prodId(code, idx), JSON.stringify(SEED_CHECKLIST), seed?.owner ? ctx.userId(seed.owner) : null]);
      for (const l of seed?.bundle ?? []) {
        await c.query("insert into bundle_lines (bundle_id, component_id, quantity) values ($1, $2, $3)", [ctx.prodId(code, idx), ctx.prodId(code, l.componentIndex), l.quantity]);
      }
    }
    await insertExperiments(c, ctx, code, code === STORE_B ? SEED_EXPERIMENTS_B : SEED_EXPERIMENTS);
  }
}
