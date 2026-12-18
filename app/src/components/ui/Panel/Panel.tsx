import { useId, type CSSProperties, type ReactNode } from "react";
import styles from "./Panel.module.css";

export interface PanelProps {
  /** Judul h2. Bila ada, panel menjadi region bernama (aria-labelledby). */
  title?: ReactNode;
  /** Slot kanan pada baris judul (tautan, tombol, badge). */
  action?: ReactNode;
  /** Padding 22 × 24. Tanpa pad: panel tabel selebar baris, isi dipotong radius. */
  pad?: boolean;
  /** Tinggi awal panel grafik tren (337 px desktop, 297 px ponsel). */
  height?: "trend";
  /** Wajib bila tidak ada `title` namun panel perlu menjadi region. */
  "aria-label"?: string;
  /** Penanda untuk uji e2e. */
  "data-testid"?: string;
  className?: string;
  style?: CSSProperties;
  children?: ReactNode;
}

/** Section putih, border, radius var(--radius). */
export function Panel({ title, action, pad = false, height, className, style, children, ...rest }: PanelProps) {
  const id = useId();
  const cls = [styles.panel, pad ? styles.pad : styles.flush, height === "trend" ? styles.trend : "", className ?? ""]
    .filter(Boolean)
    .join(" ");
  const hasTitle = title != null && title !== false;
  return (
    <section
      className={cls}
      style={style}
      aria-labelledby={hasTitle ? id : undefined}
      aria-label={hasTitle ? undefined : rest["aria-label"]}
      data-testid={rest["data-testid"]}
    >
      {hasTitle ? <PanelHeader title={title} headingId={id} action={action} inset={!pad} /> : null}
      {children}
    </section>
  );
}

export interface PanelHeaderProps {
  title: ReactNode;
  headingId?: string;
  action?: ReactNode;
  /** Padding sendiri untuk panel tabel (21/24/16). */
  inset?: boolean;
  className?: string;
}

/** Baris h2 + aksi kanan. */
export function PanelHeader({ title, headingId, action, inset = false, className }: PanelHeaderProps) {
  const cls = [styles.header, inset ? styles.inset : "", className ?? ""].filter(Boolean).join(" ");
  return (
    <div className={cls}>
      <h2 id={headingId}>{title}</h2>
      {action ? <div className={styles.action}>{action}</div> : null}
    </div>
  );
}
