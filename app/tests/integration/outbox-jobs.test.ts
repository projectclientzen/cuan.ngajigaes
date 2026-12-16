import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { claim, complete, enqueue, fail, requeueStale } from "../../src/server/db/jobs";
import { appendOutbox, listOutboxSince, outboxBounds, OUTBOX_CHANNEL } from "../../src/server/db/outbox";
import { withTx } from "../../src/server/db/tx";
import { connect, one, sleep, tempDatabase } from "./helpers";

const serverUrl = inject("serverUrl");
const seededUrl = inject("seededUrl");

let pool: Pool;
let storeA: string;
let storeB: string;

beforeAll(async () => {
  pool = new Pool({ connectionString: seededUrl, max: 8 });
  const r = await pool.query<{ id: string; code: string }>("select id, code from stores");
  storeA = r.rows.find((x) => x.code === "store-demo")!.id;
  storeB = r.rows.find((x) => x.code === "store-b")!.id;
});
afterAll(async () => {
  await pool.end();
});

describe("change_outbox: revisi per toko", () => {
  it("naik satu per panggilan, independen antartoko, dan urut", async () => {
    const a0 = (await outboxBounds(pool, storeA)).max;
    const b0 = (await outboxBounds(pool, storeB)).max;
    const r = await withTx(async (tx) => [await appendOutbox(tx, storeA, "order", "NG-1"), await appendOutbox(tx, storeA, "payment", "NG-1")], pool);
    expect(r).toEqual([a0 + 1, a0 + 2]);
    expect(await withTx((tx) => appendOutbox(tx, storeB, "order", "NG20001"), pool)).toBe(b0 + 1);
    const list = await listOutboxSince(pool, storeA, a0);
    expect(list.map((x) => [x.revision, x.kind, x.entityId])).toEqual([[a0 + 1, "order", "NG-1"], [a0 + 2, "payment", "NG-1"]]);
    expect((await listOutboxSince(pool, storeA, a0 + 2)).length).toBe(0);
  });

  it("transaksi dibatalkan tidak meninggalkan celah revisi", async () => {
    const before = (await outboxBounds(pool, storeA)).max;
    await expect(
      withTx(async (tx) => {
        await appendOutbox(tx, storeA, "order", "BATAL");
        throw new Error("batal");
      }, pool),
    ).rejects.toThrow("batal");
    expect(await withTx((tx) => appendOutbox(tx, storeA, "order", "OK"), pool)).toBe(before + 1);
  });

  it("transaksi bersamaan pada toko yang sama diserialkan menurut urutan commit", async () => {
    const before = (await outboxBounds(pool, storeA)).max;
    const c1 = await pool.connect();
    const c2 = await pool.connect();
    try {
      await c1.query("BEGIN");
      const r1 = await appendOutbox(c1, storeA, "order", "T1");
      await c2.query("BEGIN");
      let r2: number | undefined;
      const p2 = appendOutbox(c2, storeA, "order", "T2").then((v) => (r2 = v));
      await sleep(200);
      expect(r2).toBeUndefined(); // menunggu c1 commit
      await c1.query("COMMIT");
      await p2;
      await c2.query("COMMIT");
      expect([r1, r2]).toEqual([before + 1, before + 2]);
    } finally {
      c1.release();
      c2.release();
    }
  });

  it("NOTIFY terkirim saat commit (bukan saat rollback) dengan muatan tanpa PII", async () => {
    const l = new Client({ connectionString: seededUrl });
    await l.connect();
    const got: { store: string; rev: number; kind: string }[] = [];
    l.on("notification", (m) => got.push(JSON.parse(m.payload ?? "{}")));
    await l.query(`LISTEN ${OUTBOX_CHANNEL}`);
    try {
      await expect(withTx(async (tx) => { await appendOutbox(tx, storeB, "order", "X"); throw new Error("x"); }, pool)).rejects.toThrow();
      await sleep(150);
      expect(got).toEqual([]);
      const rev = await withTx((tx) => appendOutbox(tx, storeB, "contact", "C-1"), pool);
      await sleep(150);
      expect(got).toEqual([{ store: storeB, rev, kind: "contact" }]);
    } finally {
      await l.end();
    }
  });

  it("unik (toko, revisi) dan event_id harus event toko yang sama", async () => {
    const c = await connect(seededUrl);
    try {
      const max = (await outboxBounds(pool, storeA)).max;
      await expect(c.query("insert into change_outbox (store_id, revision, entity_kind) values ($1, $2, 'order')", [storeA, max])).rejects.toMatchObject({ code: "23505" });
      // event milik toko B tidak boleh dikaitkan dengan outbox toko A
      const conn = await one<{ id: string }>(c, "select id from connections where store_id = $1 and provider = 'scalev'", [storeB]);
      const ev = await one<{ id: string }>(
        c,
        `insert into event_inbox (store_id, connection_id, source, external_event_id, kind, signature_valid, payload, payload_sha256)
         values ($1, $2, 'scalev', 'outbox-fk-test', 'x', true, '{}'::jsonb, 'x') returning id`,
        [storeB, conn.id],
      );
      try {
        await expect(c.query("select ng_append_outbox($1, $2, 'order', 'X')", [storeA, ev.id])).rejects.toMatchObject({ code: "23503" });
      } finally {
        await c.query("delete from event_inbox where id = $1", [ev.id]);
      }
    } finally {
      await c.end();
    }
  });
});

describe("jobs: antrean berbasis tabel", () => {
  let db: Awaited<ReturnType<typeof tempDatabase>>;
  let jp: Pool;
  beforeAll(async () => {
    db = await tempDatabase(serverUrl);
    const { migrate } = await import("../../scripts/lib/migrate");
    await migrate(db.url);
    jp = new Pool({ connectionString: db.url, max: 4 });
  });
  afterAll(async () => {
    await jp.end();
    await db.drop();
  });

  it("kunci dedupe membuat pekerjaan pascapembelian unik", async () => {
    const a = await enqueue(jp, { queue: "inbox", kind: "postpurchase", dedupeKey: "postpurchase:o1" });
    const b = await enqueue(jp, { queue: "inbox", kind: "postpurchase", dedupeKey: "postpurchase:o1" });
    const c = await enqueue(jp, { queue: "outbox", kind: "postpurchase", dedupeKey: "postpurchase:o1" }); // antrean lain
    expect([a.created, b.created, c.created]).toEqual([true, false, true]);
  });

  it("dua worker mengklaim tanpa tumpang tindih (SKIP LOCKED)", async () => {
    for (let i = 0; i < 6; i++) await enqueue(jp, { queue: "q-claim", kind: "k", payload: { i } });
    const [x, y] = await Promise.all([claim(jp, "q-claim", "w1", 4), claim(jp, "q-claim", "w2", 4)]);
    const ids = [...x, ...y].map((j) => j.id);
    expect(ids.length).toBe(6);
    expect(new Set(ids).size).toBe(6);
    for (const j of [...x, ...y]) await complete(jp, j.id);
    expect(await claim(jp, "q-claim", "w1")).toEqual([]);
  });

  it("gagal: dijadwalkan ulang dengan backoff lalu dead setelah percobaan habis", async () => {
    await enqueue(jp, { queue: "q-fail", kind: "k", maxAttempts: 2 });
    const [j1] = await claim(jp, "q-fail", "w");
    await fail(jp, j1!.id, "gagal pertama");
    const row = await jp.query("select state, attempts from jobs where id = $1", [j1!.id]);
    expect(row.rows[0]).toMatchObject({ state: "queued", attempts: 1 });
    expect(await claim(jp, "q-fail", "w")).toEqual([]); // belum waktunya (backoff)
    await jp.query("update jobs set run_at = now() where id = $1", [j1!.id]);
    const [j2] = await claim(jp, "q-fail", "w");
    await fail(jp, j2!.id, "gagal kedua");
    const r = await jp.query("select state, attempts from jobs where id = $1", [j1!.id]);
    expect(r.rows[0]).toMatchObject({ state: "dead", attempts: 2 });
  });

  it("requeueStale mengembalikan pekerjaan dari worker yang mati", async () => {
    await enqueue(jp, { queue: "q-stale", kind: "k" });
    const [j] = await claim(jp, "q-stale", "mati");
    await jp.query("update jobs set locked_at = now() - interval '10 minutes' where id = $1", [j!.id]);
    expect(await requeueStale(jp, "q-stale", 300)).toBe(1);
    expect((await claim(jp, "q-stale", "hidup")).length).toBe(1);
  });
});
