// Klien pembaruan langsung tanpa React: membuka EventSource, menjalankan mesin status, mengatur polling dan sambung ulang,
// dan memuat ulang panel terkait dengan penggabungan (throttle) agar 100 perubahan beruntun tidak memicu 100 permintaan.
import { LIVE_PATH, isLiveKind, type ChangeData, type HelloData, type LiveKind, type ResyncData } from "@/domain/live";
import { DEFAULT_CONFIG, initialState, reduce, type Effect, type MachineConfig, type MachineEvent, type MachineState, type LiveStatus } from "./machine";

export interface EventSourceLike {
  readyState: number;
  onerror: ((ev: unknown) => void) | null;
  addEventListener(type: string, cb: (ev: { data: string }) => void): void;
  close(): void;
}

export interface ClientDeps {
  open(url: string): EventSourceLike;
  /** Periksa server (GET /api/v1/overview). Melempar bila gagal. */
  poll(): Promise<void>;
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(h: unknown): void;
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(h: unknown): void;
  hidden(): boolean;
  /** Segarkan data server-render (kotak Integrasi di sidebar) bila jenis `source` berubah. */
  refreshShell?(): void;
  config?: MachineConfig;
  /** Jarak minimum antar pemuatan ulang panel (ms). */
  minRevalidateMs?: number;
  /** Penundaan agar rentetan perubahan digabung (ms). */
  settleMs?: number;
}

export interface LiveSnapshot {
  status: LiveStatus;
  revision: number | null;
}

export type Subscription = { kinds: readonly LiveKind[] | "all"; run: () => void };

const CLOSED = 2;

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export class LiveClient {
  private st: MachineState = initialState();
  private es: EventSourceLike | null = null;
  private subs = new Set<Subscription>();
  private watchers = new Set<() => void>();
  private snap: LiveSnapshot = { status: "connecting", revision: null };
  private tickTimer: unknown = null;
  private stopped = true;
  private pending: Set<LiveKind> | "all" | null = null;
  private flushTimer: unknown = null;
  private lastFlushAt = -Infinity;
  private readonly cfg: MachineConfig;
  /** Untuk tes dan bukti: jumlah pemuatan ulang yang dijalankan dan jumlah sambungan yang dibuka. */
  stats = { flushes: 0, opens: 0, polls: 0 };

  constructor(private deps: ClientDeps) {
    this.cfg = deps.config ?? DEFAULT_CONFIG;
  }

  get snapshot(): LiveSnapshot {
    return this.snap;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.connect(null);
    this.tickTimer = this.deps.setInterval(() => this.dispatch({ type: "tick", at: this.deps.now() }), 1000);
  }

  stop(): void {
    this.stopped = true;
    if (this.tickTimer !== null) this.deps.clearInterval(this.tickTimer);
    if (this.flushTimer !== null) this.deps.clearTimeout(this.flushTimer);
    this.tickTimer = this.flushTimer = null;
    this.es?.close();
    this.es = null;
  }

  /** Daftarkan panel; `run` dipanggil bila jenis datanya berubah. */
  subscribe(kinds: readonly LiveKind[] | "all", run: () => void): () => void {
    const s: Subscription = { kinds, run };
    this.subs.add(s);
    return () => void this.subs.delete(s);
  }

  /** Untuk useSyncExternalStore. */
  watch(cb: () => void): () => void {
    this.watchers.add(cb);
    return () => void this.watchers.delete(cb);
  }

  /** Tab kembali terlihat: jalankan pemuatan ulang yang tertunda. */
  visible(): void {
    if (this.pending) this.scheduleFlush();
  }

  online(): void {
    this.dispatch({ type: "online", at: this.deps.now() });
  }

  // ---------- internal ----------

  private connect(after: number | null): void {
    this.es?.close();
    const es = this.deps.open(after === null ? LIVE_PATH : `${LIVE_PATH}?after=${after}`);
    this.es = es;
    this.stats.opens++;
    const live = (fn: () => void) => () => {
      if (this.es === es && !this.stopped) fn();
    };
    es.onerror = live(() => {
      // Peramban mencoba lagi sendiri selama CONNECTING; CLOSED berarti server menolak (401/503/bukan SSE).
      this.dispatch({ type: "error", at: this.deps.now(), closed: es.readyState === CLOSED });
    });
    const on = <T,>(type: string, parse: (j: unknown) => T | null, ev: (d: T, at: number) => MachineEvent) =>
      es.addEventListener(type, (m) => {
        if (this.es !== es || this.stopped) return;
        let data: T | null = null;
        try {
          data = parse(JSON.parse(m.data));
        } catch {
          /* pesan rusak diabaikan */
        }
        if (data !== null) this.dispatch(ev(data, this.deps.now()));
      });
    on<HelloData>("hello", (j) => (isObj(j) && isNum(j.revision) && typeof j.store_id === "string" ? (j as unknown as HelloData) : null), (data, at) => ({ type: "hello", at, data }));
    on<ChangeData>(
      "change",
      (j) => {
        if (!isObj(j) || !isNum(j.revision) || !isNum(j.from_revision) || !Array.isArray(j.kinds)) return null;
        return { ...(j as unknown as ChangeData), kinds: (j.kinds as unknown[]).filter(isLiveKind) };
      },
      (data, at) => ({ type: "change", at, data }),
    );
    on<{ revision: number }>("heartbeat", (j) => (isObj(j) && isNum(j.revision) ? { revision: j.revision } : null), (_d, at) => ({ type: "heartbeat", at }));
    on<ResyncData>("resync", (j) => (isObj(j) && isNum(j.revision) ? (j as unknown as ResyncData) : null), (data, at) => ({ type: "resync", at, data }));
  }

  private dispatch(e: MachineEvent): void {
    if (this.stopped) return;
    const { state, effects } = reduce(this.st, e, this.cfg);
    const changed = state.status !== this.st.status || state.revision !== this.st.revision;
    this.st = state;
    if (changed) {
      this.snap = { status: state.status, revision: state.revision };
      for (const w of [...this.watchers]) w();
    }
    for (const fx of effects) this.run(fx);
  }

  private run(fx: Effect): void {
    if (fx.type === "reconnect") this.connect(fx.after);
    else if (fx.type === "revalidate") this.schedule(fx.kinds);
    else {
      this.stats.polls++;
      this.deps.poll().then(
        () => this.dispatch({ type: "pollOk", at: this.deps.now() }),
        () => undefined, // 401 ditangani pemanggil poll (arahkan ke /masuk); galat lain: coba lagi pada polling berikutnya
      );
    }
  }

  private schedule(kinds: readonly LiveKind[] | "all"): void {
    if (kinds === "all" || kinds.includes("resync")) this.pending = "all";
    else if (this.pending !== "all") {
      const p: Set<LiveKind> = this.pending ?? new Set<LiveKind>();
      for (const k of kinds) p.add(k);
      this.pending = p;
    }
    this.scheduleFlush();
  }

  private scheduleFlush(): void {
    if (this.flushTimer !== null || this.deps.hidden()) return;
    const min = this.deps.minRevalidateMs ?? 1000;
    const settle = this.deps.settleMs ?? 150;
    const wait = Math.max(settle, this.lastFlushAt + min - this.deps.now());
    this.flushTimer = this.deps.setTimeout(() => {
      this.flushTimer = null;
      this.flush();
    }, wait);
  }

  private flush(): void {
    const p = this.pending;
    if (!p || this.stopped) return;
    if (this.deps.hidden()) return; // dijalankan saat tab terlihat lagi
    this.pending = null;
    this.lastFlushAt = this.deps.now();
    this.stats.flushes++;
    for (const s of [...this.subs]) {
      if (p === "all" || s.kinds === "all" || s.kinds.some((k) => p.has(k))) s.run();
    }
    if (p === "all" || p.has("source")) this.deps.refreshShell?.();
  }
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}
