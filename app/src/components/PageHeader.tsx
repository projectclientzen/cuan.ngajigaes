import type { ReactNode } from "react";
import styles from "./PageHeader.module.css";

/** Judul halaman (Fraunces) + keterangan + slot aksi di kanan (di ponsel pindah ke bawah judul). */
export function PageHeader({ title, sub, actions }: { title: string; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <div className={styles.title}>
      <div>
        <h1>{title}</h1>
        {sub ? <p>{sub}</p> : null}
      </div>
      <div className={styles.actions}>{actions}</div>
    </div>
  );
}
