// Sumber perubahan PostgreSQL: satu koneksi LISTEN ng_outbox per proses (singleton), dibangunkan oleh NOTIFY
// dan membaca perubahan lewat change_outbox. NOTIFY hanya pemicu; kelengkapan dan urutan dijamin oleh kueri revisi.
import { Client, type Pool } from "pg";
import { isLiveKind, type LiveKind } from "@/domain/live";
import { OUTBOX_CHANNEL } from "@/server/db/outbox";
import { getPool } from "@/server/db/pool";
import { maybeOne, rows, toSafeInt } from "@/server/db/tx";
import { assertSafeDatabaseUrl, resolveDatabaseUrl } from "@/server/db/url";
import type { Bounds, LiveSource, RawChange } from "./source";

export interface PgSourceOptions {
  /** Pool untuk kueri. Default: pool aplikasi. */
  pool?: () => Pool;
  /** URL untuk koneksi LISTEN. Default: DATABASE_URL yang sama dengan pool. */
  connectionString?: () => string;
  /** Jeda sambung ulang (ms): mulai dan batas atas. */
  backoff?: { startMs: number; maxMs: number };
}

export class PgSource implements LiveSource {
  private listeners = new Map<string, Set<() => void>>();
  private client: Client | null = null;
  private connecting = false;
  private stopped = false;
  private retryTimer: NodeJS.Timeout | null = null;
  private backoffMs: number;
  private codeToUuid = new Map<string, string>();
  /** Penanda bangun per toko: kueri yang mulai sebelum bangun terakhir tidak boleh dipakai bersama. */
  private wakeSeq = new Map<string, number>();
  private inflight = new Map<string, { seq: number; p: Promise<RawChange[]> }>();
  private readonly opts: Required<Pick<PgSourceOptions, "pool" | "connectionString" | "backoff">>;
  /** Untuk tes dan diagnosis. */
  stats = { connects: 0, notifications: 0, reconnects: 0 };

  constructor(opts: PgSourceOptions = {}) {
    this.opts = {
      pool: opts.pool ?? getPool,
      connectionString:
        opts.connectionString ??
        (() => {
          const url = resolveDatabaseUrl();
          if (!url) throw new Error("DATABASE_URL belum diatur.");
          assertSafeDatabaseUrl(url);
          return url;
        }),
      backoff: opts.backoff ?? { startMs: 500, maxMs: 30_000 },
    };
    this.backoffMs = this.opts.backoff.startMs;
  }

  get listening(): boolean {
    return this.client !== null;
  }

  async resolveStore(code: string, uuidHint?: string): Promise<string | null> {
    if (uuidHint) return uuidHint;
    const hit = this.codeToUuid.get(code);
    if (hit) return hit;
    const r = await maybeOne<{ id: string }>(this.opts.pool(), "select id from stores where code = $1", [code]);
    if (r) this.codeToUuid.set(code, r.id);
    return r?.id ?? null;
  }

  /** max memakai penghitung toko (tetap benar walau seluruh baris sudah dihapus retensi). */
  async bounds(store: string): Promise<Bounds> {
    const r = await maybeOne<{ min: string | null; max: string | null }>(
      this.opts.pool(),
      `select (select min(revision) from change_outbox where store_id = $1)::text as min,
              (select last_revision from store_revisions where store_id = $1)::text as max`,
      [store],
    );
    const max = r?.max ? toSafeInt(r.max) : 0;
    return { min: r?.min ? toSafeInt(r.min) : max + 1, max };
  }

  since(store: string, after: number, limit: number): Promise<RawChange[]> {
    // Banyak pelanggan toko yang sama dengan titik baca sama berbagi satu kueri, selama tidak ada bangun baru.
    const key = `${store}|${after}|${limit}`;
    const seq = this.wakeSeq.get(store) ?? 0;
    const cur = this.inflight.get(key);
    if (cur && cur.seq === seq) return cur.p;
    const p = rows<{ revision: string; entity_kind: string }>(
      this.opts.pool(),
      "select revision::text, entity_kind from change_outbox where store_id = $1 and revision > $2 order by change_outbox.revision limit $3",
      [store, after, limit],
    ).then((r) =>
      r.map((x) => ({ revision: toSafeInt(x.revision), kind: (isLiveKind(x.entity_kind) ? x.entity_kind : "resync") as LiveKind })),
    );
    this.inflight.set(key, { seq, p });
    const done = () => {
      if (this.inflight.get(key)?.p === p) this.inflight.delete(key);
    };
    p.then(done, done);
    return p;
  }

  onWake(store: string, cb: () => void): () => void {
    this.start();
    let set = this.listeners.get(store);
    if (!set) this.listeners.set(store, (set = new Set()));
    set.add(cb);
    return () => {
      const s = this.listeners.get(store);
      if (!s) return;
      s.delete(cb);
      if (s.size === 0) this.listeners.delete(store);
    };
  }

  /** Mulai mendengarkan (idempoten). */
  start(): void {
    if (this.stopped || this.client || this.connecting || this.retryTimer) return;
    void this.connect();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const c = this.client;
    this.client = null;
    if (c) await c.end().catch(() => undefined);
  }

  private bump(store: string): void {
    this.wakeSeq.set(store, (this.wakeSeq.get(store) ?? 0) + 1);
  }

  private wake(store: string): void {
    this.bump(store);
    for (const cb of [...(this.listeners.get(store) ?? [])]) {
      try {
        cb();
      } catch {
        /* pelanggan yang rusak tidak boleh menghentikan yang lain */
      }
    }
  }

  private wakeAll(): void {
    for (const store of [...this.listeners.keys()]) this.wake(store);
  }

  private onNotification(payload: string | undefined): void {
    this.stats.notifications++;
    let store: string | null = null;
    try {
      const j = JSON.parse(payload ?? "{}") as { store?: unknown };
      if (typeof j.store === "string") store = j.store;
    } catch {
      /* muatan rusak: bangunkan semua */
    }
    if (store) this.wake(store);
    else this.wakeAll();
  }

  private async connect(): Promise<void> {
    this.connecting = true;
    let c: Client | null = null;
    try {
      c = new Client({ connectionString: this.opts.connectionString(), application_name: "ngajigaes-live" });
      // Satu penanganan pemutusan untuk 'error' maupun 'end' (keduanya bisa terjadi berurutan).
      let down = false;
      const onDown = () => {
        if (down) return;
        down = true;
        if (this.client === c) this.client = null;
        c?.removeAllListeners();
        c?.on("error", () => undefined);
        void c?.end().catch(() => undefined);
        this.stats.reconnects++;
        this.scheduleReconnect();
      };
      c.on("error", onDown);
      c.on("end", onDown);
      c.on("notification", (m) => this.onNotification(m.payload));
      await c.connect();
      await c.query(`LISTEN ${OUTBOX_CHANNEL}`);
      if (this.stopped) {
        await c.end().catch(() => undefined);
        return;
      }
      this.client = c;
      this.backoffMs = this.opts.backoff.startMs;
      this.stats.connects++;
      // Notifikasi selama terputus hilang; bangunkan semua pelanggan agar mengejar lewat kueri revisi.
      this.wakeAll();
    } catch {
      if (c) void c.end().catch(() => undefined);
      this.stats.reconnects++;
      this.scheduleReconnect();
    } finally {
      this.connecting = false;
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.retryTimer) return;
    const wait = this.backoffMs;
    this.backoffMs = Math.min(this.opts.backoff.maxMs, this.backoffMs * 2);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.connect();
    }, wait);
    this.retryTimer.unref?.();
  }
}
