// Regresi: revisi dibaca sebagai teks dulu diurutkan "100" < "91", sehingga aliran mengirim resync palsu
// saat revisi melewati 99. Empat putaran x 30 event serentak membawa revisi dari 0 ke 120.
import { afterAll, beforeAll, expect, inject, it } from "vitest";
import { applyScalevEvent, liveDb, pgSource, subscribe, type LiveDb } from "./live-helpers";
import type { PgSource } from "../../src/server/live/pg-source";

let db: LiveDb;
let src: PgSource;
beforeAll(async () => { db = await liveDb(inject("serverUrl")); src = pgSource(db); });
afterAll(async () => { await src.stop(); await db.drop(); });

it("revisi melewati 99 tetap dikirim sebagai change berurutan tanpa resync", async () => {
  for (let k = 0; k < 4; k++) {
    const s = subscribe(src, { store: db.storeB, storeCode: "store-b" });
    await s.until(() => s.of("hello").length === 1);
    const revs = await Promise.all(Array.from({ length: 30 }, () => applyScalevEvent(db, "B")));
    const last = Math.max(...revs);
    await s.until(() => s.changes().some((c) => c.revision === last), 3000);
    expect(s.of("resync")).toHaveLength(0);
    const ch = s.changes();
    for (let i = 1; i < ch.length; i++) expect(ch[i]!.from_revision).toBe(ch[i - 1]!.revision + 1);
    s.close();
  }
});
