// Store memori untuk mode demo (tanpa PostgreSQL). State per toko, hilang saat proses restart.
import { randomUUID } from "node:crypto";
import { DEMO_USERS } from "@/demo/users";
import { SEED_CHECKLIST, SEED_EXPERIMENTS, SEED_PRODUCTS } from "@/demo/produk-seed";
import { DEFAULT_MIN_EVIDENCE, isOpen, nextExperimentCode, type ExperimentRecord, type ProductMeta } from "@/domain/produk";
import { publishFixtureChange } from "@/server/live";
import { getRepository } from "@/server/repo";
import type { ProdukStore, Saved, StoreRef, UnmappedRow } from "./store";

interface State {
  products: ProductMeta[];
  experiments: ExperimentRecord[];
  idem: Map<string, { hash: string; code: string }>;
}

const OWNER_ID: Record<string, string> = { owner: "demo-owner", marketing: "demo-marketing", cs: "demo-cs", finance: "demo-finance" };
const SEED_AT = "2026-12-01T09:00:00+07:00";

async function build(code: string): Promise<State> {
  const raw = await getRepository().getProducts(code);
  const products: ProductMeta[] = raw.map((p, i) => {
    const seed = SEED_PRODUCTS[i];
    return {
      index: p.id,
      key: `demo-product-${p.id}`,
      sku: `SIM-DEMO-${p.id}`,
      readiness: "ready",
      // Status jual diturunkan dari data demo; "Diuji" pada demo.json menjadi eksperimen berjalan, bukan status jual.
      salesStatus: p.status === "Aktif" ? "active" : "inactive",
      checklist: { ...SEED_CHECKLIST },
      ownerId: seed?.owner ? (OWNER_ID[seed.owner] ?? null) : null,
      revision: 1,
      bundle: (seed?.bundle ?? []).map((l) => ({ ...l })),
    };
  });
  const experiments: ExperimentRecord[] = SEED_EXPERIMENTS.map((s, n) => {
    const v = s.verdict;
    const code = `EXP-${String(n + 1).padStart(3, "0")}`;
    return {
      code,
      productIndex: s.input.productIndex,
      ownerId: s.owner ? (OWNER_ID[s.owner] ?? null) : null,
      title: s.input.title,
      hypothesis: s.input.hypothesis,
      variable: s.input.variable,
      kind: s.input.kind,
      status: s.status,
      startsOn: s.input.startsOn,
      endsOn: s.input.endsOn,
      spendCap: s.input.spendCap,
      lossLimit: s.input.lossLimit,
      targetCpa: s.input.targetCpa,
      capacity: s.input.capacity,
      minEvidence: { ...DEFAULT_MIN_EVIDENCE, ...s.input.minEvidence },
      verdict: v?.verdict ?? null,
      verdictReason: v?.reason ?? null,
      verdictBy: v ? "Mas Zen" : null,
      verdictAt: v?.at ?? null,
      reviewOn: s.input.reviewOn,
      reviewNote: null,
      revision: 1,
      createdAt: SEED_AT,
      updatedAt: SEED_AT,
      materials: s.input.materials.map((m, i) => ({ id: `${code}-m${i + 1}`, ...m })),
      decisions: v ? [{ id: `${code}-d1`, verdict: v.verdict, reason: v.reason, reviewOn: v.reviewOn, decidedBy: "Mas Zen", decidedAt: v.at }] : [],
    };
  });
  return { products, experiments, idem: new Map() };
}

const clone = <T>(v: T): T => structuredClone(v);

export function createMemoryStore(): ProdukStore {
  const states = new Map<string, Promise<State>>();
  const state = (s: StoreRef): Promise<State> => {
    let p = states.get(s.code);
    if (!p) {
      p = build(s.code);
      states.set(s.code, p);
      p.catch(() => states.delete(s.code));
    }
    return p;
  };
  const validOwner = (id: string | null) => id === null || DEMO_USERS.some((u) => u.id === id);

  return {
    async listProducts(s) {
      return clone((await state(s)).products);
    },

    async saveProduct(s, next, expected) {
      const st = await state(s);
      const i = st.products.findIndex((p) => p.index === next.index);
      if (i < 0) return { ok: false, reason: "not_found" };
      const cur = st.products[i]!;
      if (cur.revision !== expected) return { ok: false, reason: "conflict" };
      if (!validOwner(next.ownerId)) return { ok: false, reason: "owner_invalid" };
      const saved: ProductMeta = { ...clone(next), revision: cur.revision + 1 };
      st.products[i] = saved;
      publishFixtureChange("product");
      return { ok: true, value: clone(saved) };
    },

    async listExperiments(s) {
      return clone((await state(s)).experiments);
    },

    async getExperiment(s, code) {
      const e = (await state(s)).experiments.find((x) => x.code === code);
      return e ? clone(e) : null;
    },

    async createExperiment(s, input, idem, actor): Promise<Saved<ExperimentRecord>> {
      const st = await state(s);
      if (!st.products.some((p) => p.index === input.productIndex)) return { ok: false, reason: "unknown_product" };
      if (!validOwner(input.ownerId)) return { ok: false, reason: "owner_invalid" };
      const k = `${actor.id}|${idem.key}`;
      const prior = st.idem.get(k);
      if (prior) {
        if (prior.hash !== idem.hash) return { ok: false, reason: "idem_conflict" };
        const e = st.experiments.find((x) => x.code === prior.code);
        if (e) return { ok: true, value: clone(e), replay: true };
      }
      const code = nextExperimentCode(st.experiments.map((e) => e.code));
      const now = new Date().toISOString();
      const rec: ExperimentRecord = {
        code,
        productIndex: input.productIndex,
        ownerId: input.ownerId,
        title: input.title.trim(),
        hypothesis: input.hypothesis.trim(),
        variable: input.variable.trim(),
        kind: input.kind,
        status: "draft",
        startsOn: input.startsOn,
        endsOn: input.endsOn,
        spendCap: input.spendCap,
        lossLimit: input.lossLimit,
        targetCpa: input.targetCpa,
        capacity: input.capacity,
        minEvidence: { ...DEFAULT_MIN_EVIDENCE, ...input.minEvidence },
        verdict: null,
        verdictReason: null,
        verdictBy: null,
        verdictAt: null,
        reviewOn: input.reviewOn,
        reviewNote: null,
        revision: 1,
        createdAt: now,
        updatedAt: now,
        materials: input.materials.map((m) => ({ id: randomUUID(), ...m })),
        decisions: [],
      };
      st.experiments.push(rec);
      st.idem.set(k, { hash: idem.hash, code });
      publishFixtureChange("product");
      return { ok: true, value: clone(rec) };
    },

    async saveExperiment(s, next, expected, o) {
      const st = await state(s);
      const i = st.experiments.findIndex((e) => e.code === next.code);
      if (i < 0) return { ok: false, reason: "not_found" };
      const cur = st.experiments[i]!;
      if (cur.revision !== expected) return { ok: false, reason: "conflict" };
      if (!validOwner(next.ownerId)) return { ok: false, reason: "owner_invalid" };
      if (isOpen(next.status) && !isOpen(cur.status)) {
        const others = st.experiments.filter((e) => e.code !== cur.code && isOpen(e.status));
        const mine = new Set(next.materials.map((m) => m.adRef).filter((a): a is string => !!a));
        if (others.some((e) => e.materials.some((m) => m.adRef && mine.has(m.adRef)))) return { ok: false, reason: "ad_in_use" };
        if (others.reduce((sum, e) => sum + e.spendCap, 0) + next.spendCap > o.budget) return { ok: false, reason: "funds" };
      }
      const saved: ExperimentRecord = {
        ...clone(next),
        revision: cur.revision + 1,
        materials: next.materials.map((m) => ({ ...m, id: m.id.startsWith("new-") ? randomUUID() : m.id })),
      };
      st.experiments[i] = saved;
      publishFixtureChange("product");
      return { ok: true, value: clone(saved) };
    },

    async listUnmapped(s): Promise<UnmappedRow[]> {
      await state(s);
      // Dataset demo tidak punya baris tanpa produk: semua order sudah terpetakan, jadi tidak ada yang menunggu.
      // (Daftar karangan sebelumnya membuat omzet per produk + belum terpetakan tidak sama dengan omzet toko.)
      return [];
    },

    async owners() {
      return DEMO_USERS.filter((u) => u.role === "owner" || u.role === "marketing" || u.role === "finance").map((u) => ({ id: u.id, name: u.name }));
    },

    async userNames(ids) {
      const m = new Map<string, string>();
      for (const id of ids) {
        const u = DEMO_USERS.find((x) => x.id === id);
        if (u) m.set(id, u.name);
      }
      return m;
    },
  };
}
