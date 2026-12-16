// Mesin status pembaruan langsung (murni, tanpa DOM atau timer): Langsung / Tertunda / Terputus + efek yang harus dijalankan.
// Aturan: PRD frontend bagian 10 dan P2-DESAIN 6.4.
import { HEARTBEAT_MS, MISSED_HEARTBEATS, POLL_MS, type ChangeData, type HelloData, type LiveKind, type ResyncData } from "@/domain/live";

export type LiveStatus = "connecting" | "live" | "delayed" | "disconnected";

export interface MachineConfig {
  heartbeatMs: number;
  /** Toleransi jaringan di atas batas heartbeat sebelum dianggap terlewat. */
  graceMs: number;
  /** Gangguan yang berlangsung selama ini menjadi Terputus (sebelumnya Tertunda). */
  disconnectAfterMs: number;
  /** Jeda antar percobaan sambung ulang manual (aliran diam). */
  reconnectEveryMs: number;
  /** Percobaan pertama setelah aliran ditutup server (401/503): peramban tidak mencoba sendiri. */
  closedRetryMs: number;
}

export const DEFAULT_CONFIG: MachineConfig = {
  heartbeatMs: HEARTBEAT_MS,
  graceMs: 2_000,
  disconnectAfterMs: 120_000,
  reconnectEveryMs: 30_000,
  closedRetryMs: 5_000,
};

export interface MachineState {
  status: LiveStatus;
  /** Revisi terakhir yang sudah diproses klien; null sebelum hello pertama. */
  revision: number | null;
  storeId: string | null;
  /** Waktu pesan terakhir (hello/change/heartbeat/resync). */
  lastSignalAt: number | null;
  /** Awal gangguan saat ini (null bila sehat). */
  interruptedAt: number | null;
  /** Jadwal sambung ulang manual berikutnya (null = biarkan peramban mencoba sendiri). */
  reconnectAt: number | null;
  /** Kapan polling berikutnya (null = tidak polling). */
  pollAt: number | null;
}

export type Effect =
  /** Muat ulang panel yang terkait jenis ini; "all" = semua panel. */
  | { type: "revalidate"; kinds: LiveKind[] | "all" }
  /** Tutup lalu buka EventSource baru dengan ?after=revision. */
  | { type: "reconnect"; after: number | null }
  /** Periksa server (GET /api/v1/overview). */
  | { type: "poll" };

export type MachineEvent =
  | { type: "hello"; at: number; data: HelloData }
  | { type: "heartbeat"; at: number }
  | { type: "change"; at: number; data: ChangeData }
  | { type: "resync"; at: number; data: ResyncData }
  /** closed = peramban tidak akan mencoba lagi (respons non-SSE seperti 401/503). */
  | { type: "error"; at: number; closed: boolean }
  | { type: "tick"; at: number }
  | { type: "pollOk"; at: number }
  | { type: "online"; at: number };

export const initialState = (): MachineState => ({
  status: "connecting",
  revision: null,
  storeId: null,
  lastSignalAt: null,
  interruptedAt: null,
  reconnectAt: null,
  pollAt: null,
});

export interface Step {
  state: MachineState;
  effects: Effect[];
}

const healthy = (s: MachineState, at: number): MachineState => ({ ...s, status: "live", lastSignalAt: at, interruptedAt: null, reconnectAt: null, pollAt: null });

/** Batas diam: dua heartbeat terlewat (+ toleransi). */
export function silenceLimitMs(c: MachineConfig): number {
  return MISSED_HEARTBEATS * c.heartbeatMs + c.graceMs;
}

export function reduce(s: MachineState, e: MachineEvent, c: MachineConfig = DEFAULT_CONFIG): Step {
  const effects: Effect[] = [];
  switch (e.type) {
    case "hello": {
      let next = healthy(s, e.at);
      if (s.revision === null || (s.storeId !== null && s.storeId !== e.data.store_id)) {
        // Sambungan pertama, atau toko berganti: revisi dasar = revisi server. Ganti toko berarti semua panel basi.
        next = { ...next, revision: e.data.revision, storeId: e.data.store_id };
        if (s.storeId !== null && s.storeId !== e.data.store_id) effects.push({ type: "revalidate", kinds: "all" });
      } else {
        // Sambung ulang: revisi dasar tetap; perubahan yang terlewat menyusul sebagai `change`.
        next = { ...next, storeId: e.data.store_id };
      }
      return { state: next, effects };
    }
    case "heartbeat":
      return { state: healthy(s, e.at), effects };
    case "change": {
      const next = healthy(s, e.at);
      const base = s.revision;
      if (base === null) return { state: { ...next, revision: e.data.revision }, effects };
      if (e.data.revision <= base) return { state: next, effects }; // sudah diproses (kiriman ganda): tidak dimuat ulang lagi
      next.revision = e.data.revision;
      if (e.data.from_revision > base + 1) effects.push({ type: "revalidate", kinds: "all" }); // celah: jangan percaya kinds
      else if (e.data.kinds.length > 0) effects.push({ type: "revalidate", kinds: e.data.kinds });
      return { state: next, effects };
    }
    case "resync": {
      const next = healthy(s, e.at);
      next.revision = e.data.revision;
      effects.push({ type: "revalidate", kinds: "all" });
      return { state: next, effects };
    }
    case "error": {
      const interruptedAt = s.interruptedAt ?? e.at;
      const status: LiveStatus = e.closed || e.at - interruptedAt >= c.disconnectAfterMs ? "disconnected" : "delayed";
      const next: MachineState = {
        ...s,
        status,
        interruptedAt,
        // Aliran ditutup: peramban tidak mencoba lagi, kita yang menyambung ulang. Selain itu peramban mencoba sendiri.
        reconnectAt: e.closed ? e.at + c.closedRetryMs : s.reconnectAt,
        pollAt: s.pollAt ?? e.at + POLL_MS,
      };
      return { state: next, effects };
    }
    case "online": {
      if (s.status === "live") return { state: s, effects };
      effects.push({ type: "reconnect", after: s.revision });
      return { state: { ...s, reconnectAt: e.at + c.reconnectEveryMs }, effects };
    }
    case "pollOk": {
      // Server terjangkau tetapi aliran belum pulih: ambil data baru dan coba sambungkan lagi.
      if (s.status === "live") return { state: { ...s, pollAt: null }, effects };
      effects.push({ type: "revalidate", kinds: "all" }, { type: "reconnect", after: s.revision });
      return { state: { ...s, pollAt: e.at + POLL_MS, reconnectAt: e.at + c.reconnectEveryMs }, effects };
    }
    case "tick": {
      let next = s;
      if (s.status === "live" && s.lastSignalAt !== null && e.at - s.lastSignalAt > silenceLimitMs(c)) {
        // Diam melewati dua heartbeat: Tertunda, polling 30 detik, dan sambung ulang dari revisi terakhir.
        next = { ...s, status: "delayed", interruptedAt: e.at, reconnectAt: e.at + c.reconnectEveryMs, pollAt: e.at + POLL_MS };
        effects.push({ type: "reconnect", after: s.revision });
      }
      if (next.status === "delayed" && next.interruptedAt !== null && e.at - next.interruptedAt >= c.disconnectAfterMs) {
        next = { ...next, status: "disconnected" };
      }
      if (next.status !== "live" && next.reconnectAt !== null && e.at >= next.reconnectAt) {
        effects.push({ type: "reconnect", after: next.revision });
        next = { ...next, reconnectAt: e.at + c.reconnectEveryMs };
      }
      if (next.status !== "live" && next.pollAt !== null && e.at >= next.pollAt) {
        effects.push({ type: "poll" });
        next = { ...next, pollAt: e.at + POLL_MS };
      }
      return { state: next, effects };
    }
  }
}
