"use client";

import { createContext, useContext, useEffect, useRef, useSyncExternalStore } from "react";
import type { LiveKind } from "@/domain/live";
import type { LiveClient, LiveSnapshot } from "./client";

/** null di luar LiveProvider (halaman masuk, tes): panel tetap bekerja tanpa pembaruan langsung. */
export const LiveContext = createContext<LiveClient | null>(null);

const SERVER: LiveSnapshot = { status: "connecting", revision: null };

/** Status koneksi dan revisi terakhir. Di luar provider: "connecting" tetap. */
export function useLive(): LiveSnapshot {
  const client = useContext(LiveContext);
  return useSyncExternalStore(
    (cb) => (client ? client.watch(cb) : () => undefined),
    () => (client ? client.snapshot : SERVER),
    () => SERVER,
  );
}

/**
 * Jalankan `run` setiap kali jenis data terkait berubah (dengan penggabungan dan jeda minimum dari LiveClient).
 * `kinds` boleh larik baru tiap render; yang dipakai isinya.
 */
export function useLiveRevalidate(kinds: readonly LiveKind[] | "all" | undefined, run: () => void): void {
  const client = useContext(LiveContext);
  const runRef = useRef(run);
  useEffect(() => {
    runRef.current = run;
  });
  const key = kinds === undefined ? "" : kinds === "all" ? "all" : [...kinds].sort().join(",");
  useEffect(() => {
    if (!client || !key) return;
    const list = key === "all" ? "all" : (key.split(",") as LiveKind[]);
    return client.subscribe(list, () => runRef.current());
  }, [client, key]);
}
