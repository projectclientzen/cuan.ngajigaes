"use client";

import { useLive } from "./context";
import type { LiveStatus } from "./machine";
import styles from "./live.module.css";

const LABEL: Record<LiveStatus, string> = {
  connecting: "Menyambung",
  live: "Langsung",
  delayed: "Tertunda",
  disconnected: "Terputus",
};

const HINT: Record<LiveStatus, string> = {
  connecting: "Menyambung ke pembaruan langsung",
  live: "Data diperbarui otomatis saat ada perubahan",
  delayed: "Pembaruan otomatis tertunda. Data diperiksa ulang tiap 30 detik",
  disconnected: "Pembaruan otomatis terputus. Data diperiksa ulang tiap 30 detik",
};

/** Indikator kecil di header: titik berwarna + teks. Perubahan status diumumkan sopan (aria-live polite). */
export function LiveIndicator() {
  const { status, revision } = useLive();
  return (
    <span className={styles.root} role="status" aria-live="polite" data-live-status={status} data-live-revision={revision ?? ""} title={HINT[status]}>
      <i className={`${styles.dot} ${styles[status]}`} aria-hidden="true" />
      <span className={styles.text}>{LABEL[status]}</span>
    </span>
  );
}
