import type { ReactNode } from "react";
import { valueSize } from "../MetricCard/metric";
import styles from "./Tiles.module.css";

export interface TileItem {
  label: string;
  /** Nilai sudah diformat. null = "Belum tersedia". */
  value: string | null;
  note?: ReactNode;
}

/** Ringkasan empat kolom bersekat dalam satu panel; 2×2 di ponsel. */
export function Tiles({ items, label, className }: { items: readonly TileItem[]; label: string; className?: string }) {
  return (
    <section className={[styles.tiles, className ?? ""].filter(Boolean).join(" ")} aria-label={label}>
      <dl className={styles.grid}>
        {items.map((it) => {
          const size = it.value ? valueSize(it.value) : "md";
          return (
            <div key={it.label} className={`${styles.tile} ${styles[size]}`}>
              <dt>{it.label}</dt>
              <dd className={`${styles.value} ${it.value == null ? styles.none : ""}`}>{it.value ?? "Belum tersedia"}</dd>
              {it.note ? <dd className={styles.note}>{it.note}</dd> : null}
            </div>
          );
        })}
      </dl>
    </section>
  );
}
