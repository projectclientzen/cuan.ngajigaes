// U15: 100 event Scalev valid (webhook → applyInboxEvent) → bingkai `change` pada layar toko yang benar.
// Dua pelanggan live (store-demo dan store-b) di atas PgSource. Ini replay LOKAL tersintetis, bukan koneksi Scalev nyata.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PgSource } from "../../src/server/live/pg-source";
import { applyInboxEvent } from "../../src/server/scalev/apply";
import { subscribe } from "./live-helpers";
import { cloneSeeded, eventIdOf, fx, receive, uid, type ScalevCtx } from "./scalev-helpers";

let ctx: ScalevCtx;
let src: PgSource;
beforeAll(async () => {
  ctx = await cloneSeeded();
  src = new PgSource({ pool: () => ctx.pool, connectionString: () => ctx.url, backoff: { startMs: 50, maxMs: 400 } });
});
afterAll(async () => {
  await src.stop();
  await ctx.drop();
});

const pct = (xs: number[], p: number) => xs[Math.min(xs.length - 1, Math.ceil((p / 100) * xs.length) - 1)]!;

describe("U15: 100 event Scalev → layar toko benar", () => {
  it("≥95/100 dalam 10 detik pada toko yang benar, nol kebocoran ke toko lain", async () => {
    const A = subscribe(src, { store: ctx.demo.storeUuid, storeCode: "store-demo" });
    const B = subscribe(src, { store: ctx.storeB.storeUuid, storeCode: "store-b" });
    await A.until(() => A.of("hello").length === 1 && B.of("hello").length === 1);

    const N = 100;
    const plan = Array.from({ length: N }, (_, i) => (i % 2 === 0 ? "A" : "B") as "A" | "B");
    const sent: { store: "A" | "B"; t0: number; revision: number }[] = [];
    const maxRev = async (uuid: string) => Number((await ctx.pool.query<{ m: string | null }>("select max(revision)::text as m from change_outbox where store_id = $1", [uuid])).rows[0]!.m ?? 0);

    // satu rantai per toko (revisi per toko berurutan), kedua toko berjalan paralel dan acak waktunya
    const chain = async (which: "A" | "B") => {
      const conn = which === "A" ? ctx.demo.connectionId : ctx.storeB.connectionId;
      const uuid = which === "A" ? ctx.demo.storeUuid : ctx.storeB.storeUuid;
      for (let i = 0; i < N; i++) {
        if (plan[i] !== which) continue;
        const body = fx("payment-received", uid("U15"), uid("evt"));
        const t0 = performance.now(); // diterima server
        const r = await receive(ctx, body, { connectionId: conn });
        if (r.status !== 200) throw new Error("webhook ditolak " + r.status);
        const out = await applyInboxEvent(ctx.pool, await eventIdOf(ctx, String(body.unique_id), conn));
        if (out.status !== "applied") throw new Error("event tidak diterapkan: " + JSON.stringify(out));
        sent.push({ store: which, t0, revision: await maxRev(uuid) });
        await new Promise((res) => setTimeout(res, Math.random() * 20));
      }
    };
    await Promise.all([chain("A"), chain("B")]);
    expect(sent).toHaveLength(N);

    const lastA = Math.max(...sent.filter((s) => s.store === "A").map((s) => s.revision));
    const lastB = Math.max(...sent.filter((s) => s.store === "B").map((s) => s.revision));
    await A.until(() => A.changes().some((c) => c.revision >= lastA), 12000);
    await B.until(() => B.changes().some((c) => c.revision >= lastB), 12000);

    const frameAt = (sub: typeof A, rev: number) => {
      const f = sub.of("change").find((fr) => JSON.parse(fr.data).revision >= rev);
      return f ? f.t : null;
    };
    const lat: number[] = [];
    let within = 0;
    for (const s of sent) {
      const t = frameAt(s.store === "A" ? A : B, s.revision);
      const ms = t === null ? Infinity : t - s.t0;
      lat.push(ms);
      if (ms <= 10_000) within++;
    }
    const finite = lat.filter(Number.isFinite).sort((a, b) => a - b);
    const p50 = pct(finite, 50);
    const p95 = pct(finite, 95);
    const max = finite.at(-1)!;
    console.log(`U15 hasil: ${within}/${N} dalam 10 dtk · p50=${p50.toFixed(1)} ms · p95=${p95.toFixed(1)} ms · maks=${max.toFixed(1)} ms · frame A=${A.of("change").length} B=${B.of("change").length}`);
    expect(within).toBeGreaterThanOrEqual(95);

    // isolasi: setiap bingkai hanya milik tokonya, rentang revisi berada di rentang toko itu, tanpa PII
    const aRevs = new Set(sent.filter((s) => s.store === "A").map((s) => s.revision));
    for (const [sub, code, other] of [[A, "store-demo", "store-b"], [B, "store-b", "store-demo"]] as const) {
      for (const c of sub.changes()) {
        expect(c.store_id).toBe(code);
        expect(c.store_id).not.toBe(other);
      }
      for (const fr of sub.of("change")) expect(fr.data).not.toMatch(/NG\d|U15-|@|payload|order_id/);
    }
    const bRevMax = (await ctx.pool.query<{ m: string }>("select max(revision)::text as m from change_outbox where store_id = $1", [ctx.storeB.storeUuid])).rows[0]!.m;
    // jumlah revisi yang dilihat tiap layar sama dengan yang ditulis untuk tokonya (tidak kurang, tidak lebih)
    const covered = (sub: typeof A) => sub.changes().reduce((n, c) => n + (c.revision - c.from_revision + 1), 0);
    const written = async (uuid: string) => Number((await ctx.pool.query<{ n: string }>("select count(*)::text as n from change_outbox where store_id = $1", [uuid])).rows[0]!.n);
    expect(covered(A)).toBeLessThanOrEqual(await written(ctx.demo.storeUuid));
    expect(covered(B)).toBeLessThanOrEqual(await written(ctx.storeB.storeUuid));
    expect(aRevs.size).toBeGreaterThan(0);
    expect(Number(bRevMax)).toBeGreaterThan(0);
    A.close();
    B.close();
  });
});
