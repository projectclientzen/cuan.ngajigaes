import { fmtTime } from "@/domain/format";
import type { IntegrationItem, SourceState } from "@/types/api";
import styles from "./SourceHealth.module.css";

const LABEL: Record<SourceState, string> = {
  live: "Langsung",
  connected: "Terhubung",
  stale: "Tertunda",
  error: "Gagal",
  pending_validation: "Menunggu validasi",
};

const DOT: Record<SourceState, "ok" | "warn" | "bad" | "idle"> = {
  live: "ok",
  connected: "ok",
  stale: "warn",
  error: "bad",
  pending_validation: "idle",
};

export type SourceHealthItem = Pick<IntegrationItem, "key" | "name" | "status" | "last_success_at"> & { simulated?: boolean };

/** Daftar sumber data dengan titik status, label teks dan waktu sukses terakhir (WIB). */
export function SourceHealth({ items }: { items: readonly SourceHealthItem[] }) {
  return (
    <ul className={styles.list}>
      {items.map((s) => (
        <li key={s.key} className={styles.item}>
          <i className={`${styles.dot} ${styles[DOT[s.status]]}`} aria-hidden="true" />
          <span className={styles.name}>{s.name}</span>
          <span className={styles.status}>{LABEL[s.status]}</span>
          <small className={styles.time}>{s.last_success_at ? `${fmtTime(s.last_success_at)} WIB` : "Belum pernah sukses"}</small>
        </li>
      ))}
    </ul>
  );
}
