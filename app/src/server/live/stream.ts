// Mesin satu aliran SSE: hello, kejar-ketinggalan, change, heartbeat, resync, pemeriksaan ulang sesi, pembersihan.
// Murni terhadap `LiveSource` sehingga bisa diuji tanpa HTTP. Pesan tanpa PII.
import {
  HEARTBEAT_MS,
  RECHECK_MS,
  RETRY_MS,
  kindVisibleTo,
  sseFrame,
  type ChangeData,
  type HelloData,
  type HeartbeatData,
  type LiveKind,
  type ResyncData,
  type ResyncReason,
} from "@/domain/live";
import { toWibIso } from "@/domain/metrics";
import type { Permission } from "@/domain/permissions";
import type { LiveSource, RawChange } from "./source";

export type Recheck = "ok" | "revoked" | "scope";

export interface StreamOptions {
  source: LiveSource;
  /** Kode toko dari sesi (stores.code) untuk pesan. */
  storeCode: string;
  /** Kunci internal toko dari `source.resolveStore`. */
  store: string;
  /** Izin efektif sesi; menentukan jenis perubahan yang boleh dilihat. */
  permissions: readonly Permission[];
  /** Revisi terakhir yang dilihat klien (Last-Event-ID / ?after=); null = sambungan baru. */
  after: number | null;
  signal: AbortSignal;
  /** Periksa ulang sesi dan izin. Melempar dianggap "revoked" (aliran ditutup; klien menyambung ulang dan diautentikasi penuh). */
  recheck: () => Promise<Recheck>;
  heartbeatMs?: number;
  recheckMs?: number;
  /** Batas selisih revisi yang dikejar lewat `change`; lebih dari itu `resync`. */
  maxCatchup?: number;
  /** Penundaan kecil agar rentetan NOTIFY digabung menjadi satu `change`. */
  wakeDebounceMs?: number;
  /** Dipanggil sekali saat aliran selesai (abort, cabut, error). */
  onClose?: () => void;
  now?: () => Date;
}

const PAGE = 500;
const DEFAULT_MAX_CATCHUP = 5000;
/** Antrean tak terkirim (klien lambat) yang membuat aliran diputus. */
const MAX_QUEUED = 64;

const enc = new TextEncoder();

export interface LiveStream {
  body: ReadableStream<Uint8Array>;
  /** Tutup dari luar (mis. dikeluarkan karena batas sambungan per pengguna). */
  close(): void;
}

/** Gabungkan perubahan menjadi satu `change`; null bila daftar kosong. Jenis yang tidak boleh dilihat peran dibuang tetapi revisinya dihitung. */
export function coalesceChanges(rows: readonly RawChange[], permissions: readonly Permission[], storeCode: string, at: Date): ChangeData | null {
  if (rows.length === 0) return null;
  const kinds: LiveKind[] = [];
  for (const r of rows) if (kindVisibleTo(permissions, r.kind) && !kinds.includes(r.kind)) kinds.push(r.kind);
  return {
    store_id: storeCode,
    from_revision: rows[0]!.revision,
    revision: rows[rows.length - 1]!.revision,
    kinds,
    at: toWibIso(at),
  };
}

export function openLiveStream(o: StreamOptions): LiveStream {
  const heartbeatMs = o.heartbeatMs ?? HEARTBEAT_MS;
  const recheckMs = o.recheckMs ?? RECHECK_MS;
  const maxCatchup = o.maxCatchup ?? DEFAULT_MAX_CATCHUP;
  const debounceMs = o.wakeDebounceMs ?? 15;
  const now = o.now ?? (() => new Date());

  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let closed = false;
  let lastSent = 0;
  let draining = false;
  let again = false;
  let ready = false;
  let wakeTimer: NodeJS.Timeout | null = null;
  let hbTimer: NodeJS.Timeout | null = null;
  let rcTimer: NodeJS.Timeout | null = null;
  let unwake: (() => void) | null = null;

  function close(): void {
    if (closed) return;
    closed = true;
    if (wakeTimer) clearTimeout(wakeTimer);
    if (hbTimer) clearInterval(hbTimer);
    if (rcTimer) clearInterval(rcTimer);
    unwake?.();
    o.signal.removeEventListener("abort", close);
    try {
      controller.close();
    } catch {
      /* sudah ditutup oleh klien */
    }
    o.onClose?.();
  }

  function send(text: string): void {
    if (closed) return;
    try {
      controller.enqueue(enc.encode(text));
      const ds = controller.desiredSize;
      if (ds !== null && ds < -MAX_QUEUED) close(); // klien tidak membaca; jangan menumpuk memori
    } catch {
      close();
    }
  }

  function resync(reason: ResyncReason, revision: number): void {
    const data: ResyncData = { store_id: o.storeCode, reason, revision };
    send(sseFrame({ event: "resync", id: revision, data }));
    lastSent = revision;
  }

  /** Baca semua yang tersisa setelah lastSent dan kirim sebagai satu `change`. Aman dipanggil berulang. */
  async function drain(): Promise<boolean> {
    if (process.env.LIVE_DEBUG) console.log("DRAIN call", { closed, ready, draining, again, lastSent });
    if (closed || !ready) return true;
    if (draining) {
      again = true;
      return true;
    }
    draining = true;
    try {
      do {
        again = false;
        const batch: RawChange[] = [];
        for (;;) {
          const cursor = batch.length ? batch[batch.length - 1]!.revision : lastSent;
          const page = await o.source.since(o.store, cursor, PAGE);
          if (process.env.LIVE_DEBUG) console.log("SINCE", cursor, page.length);
          batch.push(...page);
          if (page.length < PAGE || batch.length >= maxCatchup) break;
        }
        if (closed || batch.length === 0) continue;
        const first = batch[0]!;
        if (first.revision > lastSent + 1 || batch.length >= maxCatchup) {
          // Baris di antaranya sudah dibersihkan retensi (atau terlalu banyak): klien harus mengambil data baru.
          resync(first.revision > lastSent + 1 ? "retention" : "gap", batch.at(-1)!.revision);
          continue;
        }
        const change = coalesceChanges(batch, o.permissions, o.storeCode, now());
        if (change) {
          send(sseFrame({ event: "change", id: change.revision, data: change }));
          lastSent = change.revision;
        }
      } while (again && !closed);
      return true;
    } catch (e) {
      // Sumber bermasalah: jangan kirim heartbeat palsu; klien akan menandai Tertunda sendiri.
      console.error("[live] gagal membaca perubahan:", e instanceof Error ? e.message : "error");
      return false;
    } finally {
      draining = false;
    }
  }

  function wake(): void {
    if (closed || wakeTimer) return;
    wakeTimer = setTimeout(() => {
      wakeTimer = null;
      void drain();
    }, debounceMs);
  }

  async function init(): Promise<void> {
    // Berlangganan dulu agar perubahan yang masuk saat inisialisasi tidak terlewat.
    unwake = o.source.onWake(o.store, wake);
    const b = await o.source.bounds(o.store);
    if (closed) return;
    const hello = (id: number): void => {
      const data: HelloData = { store_id: o.storeCode, revision: b.max, heartbeat_ms: heartbeatMs, server_time: toWibIso(now()) };
      send(sseFrame({ retry: RETRY_MS, id, event: "hello", data }));
    };
    const after = o.after;
    if (after === null) {
      lastSent = b.max;
      hello(b.max);
    } else if (after > b.max) {
      // Klien lebih maju dari server (basis data dipulihkan, demo dimulai ulang).
      lastSent = b.max;
      hello(b.max);
      resync("gap", b.max);
    } else if (after < b.min - 1) {
      lastSent = b.max;
      hello(b.max);
      resync("retention", b.max);
    } else if (b.max - after > maxCatchup) {
      lastSent = b.max;
      hello(b.max);
      resync("gap", b.max);
    } else {
      // id hello = revisi yang diklaim klien, supaya sambungan yang putus sebelum `change` selesai tetap mengejar dari titik yang benar.
      lastSent = after;
      hello(after);
    }
    ready = true;
    await drain();
    hbTimer = setInterval(() => {
      void (async () => {
        // Heartbeat juga menyapu perubahan yang terlewat (NOTIFY hilang); bila sumber gagal, tidak ada heartbeat.
        if (!(await drain()) || closed) return;
        const data: HeartbeatData = { revision: lastSent, server_time: toWibIso(now()) };
        send(sseFrame({ event: "heartbeat", data }));
      })();
    }, heartbeatMs);
    rcTimer = setInterval(() => {
      void (async () => {
        let r: Recheck;
        try {
          r = await o.recheck();
        } catch {
          r = "revoked";
        }
        if (closed || r === "ok") return;
        if (r === "scope") resync("forbidden_scope", lastSent);
        close();
      })();
    }, recheckMs);
  }

  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
      if (o.signal.aborted) {
        close();
        return;
      }
      o.signal.addEventListener("abort", close, { once: true });
      init().catch((e) => {
        console.error("[live] gagal membuka aliran:", e instanceof Error ? e.message : "error");
        close();
      });
    },
    cancel() {
      close();
    },
  });
  return { body, close };
}

/** Pembatas jumlah aliran terbuka per proses, per toko dan per pengguna. Yang lebih lama dikeluarkan bila pengguna melewati batas. */
export class LiveRegistry {
  private entries = new Set<{ store: string; userId: string; close: () => void }>();
  constructor(private limits = { total: 1000, perStore: 300, perUser: 8 }) {}

  get size(): number {
    return this.entries.size;
  }

  /** false bila penuh. `attach` mendaftarkan fungsi tutup dan mengembalikan pelepas. */
  admit(store: string, userId: string): ((close: () => void) => () => void) | null {
    const all = [...this.entries];
    if (all.length >= this.limits.total) return null;
    if (all.filter((e) => e.store === store).length >= this.limits.perStore) return null;
    const mine = all.filter((e) => e.userId === userId);
    for (const e of mine.slice(0, Math.max(0, mine.length - this.limits.perUser + 1))) e.close();
    return (close) => {
      const entry = { store, userId, close };
      this.entries.add(entry);
      return () => void this.entries.delete(entry);
    };
  }
}
