import { BookOpen } from "lucide-react";
import type { CSSProperties } from "react";
import styles from "./ProductCover.module.css";

export interface ProductCoverProps {
  /** Warna sampul (hex). */
  color: string;
  /** Teks pendek di sampul (mis. "365"). Kosong = ikon buku. */
  label?: string;
}

/** Sampul mini 31 × 41 px. Dekoratif. */
export function ProductCover({ color, label }: ProductCoverProps) {
  return (
    <i className={styles.cover} style={{ "--book": color } as CSSProperties} aria-hidden="true">
      {label ? label : <BookOpen size={15} />}
      <small>✦</small>
    </i>
  );
}
