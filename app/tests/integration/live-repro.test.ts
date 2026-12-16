import { afterAll, beforeAll, expect, inject, it } from "vitest";
import { applyScalevEvent, liveDb, pgSource, subscribe, type LiveDb } from "./live-helpers";
import type { PgSource } from "../../src/server/live/pg-source";

let db: LiveDb;
let src: PgSource;
beforeAll(async () => { db = await liveDb(inject("serverUrl")); src = pgSource(db); });
afterAll(async () => { await src.stop(); await db.drop(); });

for (let k = 0; k < 15; k++) {
  it("repro " + k, async () => {
    const s = subscribe(src, { store: db.storeB, storeCode: "store-b" });
    await s.until(() => s.of("hello").length === 1);
    const revs = await Promise.all(Array.from({ length: 30 }, () => applyScalevEvent(db, "B")));
    const last = Math.max(...revs);
    await s.until(() => s.changes().some((c) => c.revision === last), 3000).catch((e) => { console.log("STUCK", last, JSON.stringify(s.changes().map(c=>[c.from_revision,c.revision]))); throw e; });
    s.close();
  });
}
