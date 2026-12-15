import { ChevronRight } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import styles from "./Row.module.css";

export interface RowProps {
  label: ReactNode;
  /** Keterangan kecil di bawah label. */
  sub?: ReactNode;
  value: ReactNode;
  /** Subtotal: hijau dan tebal. */
  variant?: "subtotal";
  href?: string;
  onClick?: () => void;
}

/** Baris label–nilai. Menjadi tautan (href) atau tombol (onClick) dengan chevron. */
export function Row({ label, sub, value, variant, href, onClick }: RowProps) {
  const cls = [styles.row, variant === "subtotal" ? styles.subtotal : "", href || onClick ? styles.action : ""].filter(Boolean).join(" ");
  const inner = (
    <>
      <span className={styles.label}>
        {label}
        {sub ? <small>{sub}</small> : null}
      </span>
      <strong className={styles.value}>
        {value}
        {href || onClick ? <ChevronRight size={14} aria-hidden="true" /> : null}
      </strong>
    </>
  );
  if (href) {
    return (
      <Link href={href} className={cls}>
        {inner}
      </Link>
    );
  }
  if (onClick) {
    return (
      <button type="button" className={cls} onClick={onClick}>
        {inner}
      </button>
    );
  }
  return <div className={cls}>{inner}</div>;
}
