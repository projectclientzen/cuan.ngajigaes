import { Pool } from "pg";
import { parseSse, type ParsedFrame } from "../../src/domain/live";
import { permissionsOf, type Role } from "../../src/domain/permissions";
import { appendOutbox } from "../../src/server/db/outbox";
import { withTx } from "../../src/server/db/tx";
import { PgSource } from "../../src/server/live/pg-source";
import { openLiveStream, type Recheck, type StreamOptions } from "../../src/server/live/stream";
import { migrate } from "../../scripts/lib/migrate";
import { tempDatabase } from "./helpers";
import { asRole } from "./roles-helpers";

export interface LiveDb {
  pool: Pool;
  url: string;
  admin: Pool;
  storeA: string;
  storeB: string;
  connA: string;
  connB: string;
  drop: () => Promise<void>;
}

/** DB sementara sendiri (migrasi + dua toko + koneksi Scalev simulasi) agar retensi dan NOTIFY tidak mengganggu berkas uji lain. */
export async function liveDb(serverUrl: string): Promise<LiveDb> {
  const db = await tempDatabase(serverUrl);
  await migrate(db.url);
  const url = asRole(db.url, "app");
  const pool = new Pool({ connectionString: url, max: 12 });
  const admin = new Pool({ connectionString: db.url, max: 2 });
  const mk = async (code: string, ext: string) => {
    const s = await pool.query<{ id: string }>("insert into stores (code, external_id, name) values ($1, $2, $1) returning id", [code, ext]);
    const c = await pool.query<{ id: string }>("insert into connections (store_id, provider, external_account) values ($1, 'scalev', $2) returning id", [s.rows[0]!.id, `acct-${code}`]);
    return { store: s.rows[0]!.id, conn: c.rows[0]!.id };
  };
  const a = await mk("store-demo", "ext-a");
  const b = await mk("store-b", "ext-b");
  return {
    pool,
    url,
    admin,
    storeA: a.store,
    storeB: b.store,
    connA: a.conn,
    connB: b.conn,
    drop: async () => {
      await pool.end();
      await admin.end();
      await db.drop();
    },
  };
}

export function pgSource(db: LiveDb, startMs = 50): PgSource {
  return new PgSource({ pool: () => db.pool, connectionString: () => db.url, backoff: { startMs, maxMs: 400 } });
}

export interface Seen extends ParsedFrame {
  /** performance.now() saat bingkai selesai dibaca. */
  t: number;
}

/** Buka aliran terhadap PgSource dan kumpulkan bingkai dengan cap waktu. */
export function subscribe(
  source: PgSource,
  o: { store: string; storeCode: string; role?: Role; after?: number | null; recheck?: () => Promise<Recheck> } & Partial<StreamOptions>,
) {
  const ctl = new AbortController();
  const { store, storeCode, role = "owner", after = null, recheck, ...rest } = o;
  const s = openLiveStream({ source, store, storeCode, permissions: permissionsOf(role), after, signal: ctl.signal, recheck: recheck ?? (async () => "ok"), ...rest });
  const frames: Seen[] = [];
  let buf = "";
  let ended = false;
  const r = s.body.getReader();
  const dec = new TextDecoder();
  void (async () => {
    for (;;) {
      const { value, done } = await r.read().catch(() => ({ value: undefined, done: true }));
      if (done) {
        ended = true;
        return;
      }
      buf += dec.decode(value, { stream: true });
      const p = parseSse(buf);
      buf = p.rest;
      const t = performance.now();
      for (const f of p.frames) frames.push({ ...f, t });
    }
  })();
  const of = (ev: string) => frames.filter((f) => f.event === ev);
  return {
    frames,
    of,
    changes: () => of("change").map((f) => JSON.parse(f.data) as { from_revision: number; revision: number; kinds: string[]; store_id: string }),
    get ended() {
      return ended;
    },
    close: () => ctl.abort(),
    /** Tunggu sampai kondisi benar (polling pendek). */
    until: async (cond: () => boolean, ms = 5000) => {
      const end = Date.now() + ms;
      while (!cond()) {
        if (Date.now() > end) throw new Error("until: batas waktu habis");
        await new Promise((res) => setTimeout(res, 10));
      }
    },
  };
}

let seq = 0;
/** Simulasi satu event Scalev yang diterapkan worker: baris inbox + revisi outbox dalam satu transaksi. */
export async function applyScalevEvent(db: LiveDb, store: "A" | "B", kind: "order" | "payment" | "refund" = "order"): Promise<number> {
  const storeId = store === "A" ? db.storeA : db.storeB;
  const conn = store === "A" ? db.connA : db.connB;
  return withTx(async (tx) => {
    const ev = await tx.query<{ id: string }>(
      `insert into event_inbox (store_id, connection_id, source, external_event_id, kind, signature_valid, payload, payload_sha256, state, occurred_at)
       values ($1, $2, 'scalev', $3, $4, true, '{}'::jsonb, 'x', 'applied', now()) returning id`,
      [storeId, conn, `live-test-${process.pid}-${++seq}`, `${kind}.updated`],
    );
    return appendOutbox(tx, storeId, kind, `NG${100000 + seq}`, ev.rows[0]!.id);
  }, db.pool);
}
