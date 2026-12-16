import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { appendOutbox } from "../../src/server/db/outbox";
import { withTx } from "../../src/server/db/tx";
import { purgeOutbox, retentionKey, scheduleRetention } from "../../src/server/live/retention";
import { applyScalevEvent, liveDb, pgSource, subscribe, type LiveDb } from "./live-helpers";
import type { PgSource } from "../../src/server/live/pg-source";

let db: LiveDb;
let src: PgSource;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeAll(async () => {
  db = await liveDb(inject("serverUrl"));
  src = pgSource(db);
});
afterAll(async () => {
  await src.stop();
  await db.drop();
});

describe("SSE di atas change_outbox + LISTEN", () => {
  it("appendOutbox → NOTIFY → pelanggan toko yang benar menerima change; toko lain tidak menerima apa pun", async () => {
    const a = subscribe(src, { store: db.storeA, storeCode: "store-demo" });
    const b = subscribe(src, { store: db.storeB, storeCode: "store-b" });
    await a.until(() => a.of("hello").length === 1 && b.of("hello").length === 1);
    expect(src.listening).toBe(true);
    const rev = await applyScalevEvent(db, "A", "order");
    await a.until(() => a.changes().some((c) => c.revision === rev));
    expect(a.changes().at(-1)).toMatchObject({ store_id: "store-demo", revision: rev, kinds: ["order"] });
    await sleep(300);
    expect(b.of("change")).toHaveLength(0); // isolasi
    // muatan tidak memuat nomor order atau PII
    expect(a.of("change").at(-1)!.data).not.toMatch(/NG\d|@|order_id|payload/);
    a.close();
    b.close();
  });

  it("satu koneksi LISTEN per proses melayani banyak pelanggan (tidak membuka koneksi per pelanggan)", async () => {
    const subs = Array.from({ length: 40 }, () => subscribe(src, { store: db.storeA, storeCode: "store-demo" }));
    await subs[0]!.until(() => subs.every((s) => s.of("hello").length === 1));
    const before = src.stats.connects;
    const rev = await applyScalevEvent(db, "A", "payment");
    await subs[0]!.until(() => subs.every((s) => s.changes().some((c) => c.revision === rev)));
    expect(src.stats.connects).toBe(before);
    const { rows } = await db.pool.query("select count(*)::int as n from pg_stat_activity where application_name = 'ngajigaes-live' and datname = current_database()");
    expect(rows[0].n).toBe(1);
    for (const s of subs) s.close();
  });

  it("Last-Event-ID: kejar tepat sekali, tanpa duplikasi saat perubahan baru menyusul", async () => {
    const r1 = await applyScalevEvent(db, "A");
    const r2 = await applyScalevEvent(db, "A", "payment");
    const r3 = await applyScalevEvent(db, "A", "refund");
    const s = subscribe(src, { store: db.storeA, storeCode: "store-demo", after: r1 });
    await s.until(() => s.changes().length >= 1);
    expect(s.of("hello")[0]!.id).toBe(String(r1));
    expect(s.changes()[0]).toMatchObject({ from_revision: r2, revision: r3, kinds: ["payment", "refund"] });
    const r4 = await applyScalevEvent(db, "A");
    await s.until(() => s.changes().some((c) => c.revision === r4));
    await sleep(200);
    const all = s.changes();
    expect(all.map((c) => [c.from_revision, c.revision])).toEqual([[r2, r3], [r4, r4]]);
    s.close();
  });

  it("revisi bersamaan dari transaksi paralel tiba berurutan tanpa celah atau duplikasi", async () => {
    const s = subscribe(src, { store: db.storeB, storeCode: "store-b" });
    await s.until(() => s.of("hello").length === 1);
    const start = Number(JSON.parse(s.of("hello")[0]!.data).revision);
    const revs = await Promise.all(Array.from({ length: 30 }, () => applyScalevEvent(db, "B")));
    const last = Math.max(...revs);
    await s.until(() => s.changes().some((c) => c.revision === last)).catch((e) => { console.log("DEBUG", start, last, JSON.stringify(s.changes()), s.of("hello").length, src.stats, src.listening); throw e; });
    const spans = s.changes();
    // rentang change saling menyambung: dari start+1 sampai last, tanpa tumpang tindih
    let expectNext = start + 1;
    for (const c of spans) {
      expect(c.from_revision).toBe(expectNext);
      expectNext = c.revision + 1;
    }
    expect(expectNext).toBe(last + 1);
    s.close();
  });

  it("peran viewer: jenis iklan/keputusan disaring, revisi tetap berurutan", async () => {
    const v = subscribe(src, { store: db.storeA, storeCode: "store-demo", role: "viewer" });
    await v.until(() => v.of("hello").length === 1);
    const r = await withTx(async (tx) => [await appendOutbox(tx, db.storeA, "ad", "AD-1"), await appendOutbox(tx, db.storeA, "decision", "DEC-1")], db.pool);
    await v.until(() => v.changes().some((c) => c.revision === r[1]));
    expect(v.changes().at(-1)).toMatchObject({ from_revision: r[0], revision: r[1], kinds: [] });
    v.close();
  });

  it("koneksi LISTEN putus: tersambung ulang dengan backoff dan mengejar perubahan yang terlewat", async () => {
    const s = subscribe(src, { store: db.storeA, storeCode: "store-demo" });
    await s.until(() => s.of("hello").length === 1);
    const reconnects = src.stats.connects;
    await db.pool.query("select pg_terminate_backend(pid) from pg_stat_activity where application_name = 'ngajigaes-live' and datname = current_database()");
    // perubahan saat pendengar mati: NOTIFY-nya tidak diterima siapa pun
    const rev = await applyScalevEvent(db, "A", "order");
    await s.until(() => s.changes().some((c) => c.revision === rev), 8000);
    expect(src.stats.connects).toBeGreaterThan(reconnects);
    expect(src.listening).toBe(true);
    s.close();
  });

  it("abort membersihkan pelanggan dari sumber", async () => {
    const s = subscribe(src, { store: db.storeA, storeCode: "store-demo" });
    await s.until(() => s.of("hello").length === 1);
    s.close();
    await s.until(() => s.ended);
    const listeners = (src as unknown as { listeners: Map<string, Set<unknown>> }).listeners;
    // tidak ada pelanggan yang tersisa dari tes ini (pelanggan tes lain sudah ditutup)
    expect([...listeners.values()].reduce((n, v) => n + v.size, 0)).toBe(0);
  });
});

describe("retensi outbox", () => {
  it("pelanggan yang tertinggal melewati retensi menerima resync; yang mutakhir tidak", async () => {
    const revs: number[] = [];
    for (let i = 0; i < 6; i++) revs.push(await applyScalevEvent(db, "B"));
    // tiga yang tertua dianggap 8 hari lalu
    await db.pool.query(
      "update change_outbox set committed_at = now() - interval '8 days' where store_id = $1 and revision <= $2",
      [db.storeB, revs[2]],
    );
    const n = await purgeOutbox(db.pool);
    expect(n).toBeGreaterThanOrEqual(3);
    const b = await src.bounds(db.storeB);
    expect(b.min).toBe(revs[3]);
    expect(b.max).toBe(revs[5]);

    const stale = subscribe(src, { store: db.storeB, storeCode: "store-b", after: revs[0]! });
    const edge = subscribe(src, { store: db.storeB, storeCode: "store-b", after: revs[2]! }); // tepat sebelum yang tertua: masih bisa dikejar
    const fresh = subscribe(src, { store: db.storeB, storeCode: "store-b", after: revs[5]! });
    await stale.until(() => stale.of("resync").length === 1);
    expect(JSON.parse(stale.of("resync")[0]!.data)).toMatchObject({ reason: "retention", revision: revs[5] });
    expect(stale.of("change")).toHaveLength(0);
    await edge.until(() => edge.changes().length === 1);
    expect(edge.changes()[0]).toMatchObject({ from_revision: revs[3], revision: revs[5] });
    expect(edge.of("resync")).toHaveLength(0);
    await sleep(150);
    expect(fresh.of("resync")).toHaveLength(0);
    expect(fresh.of("change")).toHaveLength(0);
    for (const s of [stale, edge, fresh]) s.close();
  });

  it("seluruh baris dibersihkan: bounds memakai penghitung toko, tidak ada resync palsu bagi klien mutakhir", async () => {
    const last = (await src.bounds(db.storeB)).max;
    await db.pool.query("update change_outbox set committed_at = now() - interval '30 days' where store_id = $1", [db.storeB]);
    await purgeOutbox(db.pool);
    expect(await src.bounds(db.storeB)).toEqual({ min: last + 1, max: last });
    const ok = subscribe(src, { store: db.storeB, storeCode: "store-b", after: last });
    const behind = subscribe(src, { store: db.storeB, storeCode: "store-b", after: last - 1 });
    await ok.until(() => ok.of("hello").length === 1 && behind.of("resync").length === 1);
    expect(ok.of("resync")).toHaveLength(0);
    const rev = await applyScalevEvent(db, "B");
    expect(rev).toBe(last + 1);
    await ok.until(() => ok.changes().some((c) => c.revision === rev));
    ok.close();
    behind.close();
  });

  it("purgeOutbox menyisakan baris baru; scheduleRetention idempoten per hari", async () => {
    const rev = await applyScalevEvent(db, "A");
    await purgeOutbox(db.pool);
    const { rows } = await db.pool.query("select count(*)::int as n from change_outbox where store_id = $1 and revision = $2", [db.storeA, rev]);
    expect(rows[0].n).toBe(1);
    const now = new Date("2026-12-15T10:00:00Z");
    expect(await scheduleRetention(db.pool, now, true)).toBe(true);
    expect(await scheduleRetention(db.pool, now, true)).toBe(false);
    const j = await db.pool.query("select run_at, state from jobs where queue = 'outbox' and dedupe_key = $1", [retentionKey(new Date("2026-12-16T20:00:00Z"))]);
    expect(j.rows).toHaveLength(1);
    expect(j.rows[0].run_at.toISOString()).toBe("2026-12-16T20:00:00.000Z");
  });
});
