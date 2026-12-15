import { ChevronLeft } from "lucide-react";
import { Button } from "../Button/Button";
import { pagerText } from "./pagination";
import styles from "./DataTable.module.css";

export interface PagerProps {
  from: number;
  to: number;
  total: number;
  hasPrev: boolean;
  hasNext: boolean;
  onPrev?: () => void;
  onNext?: () => void;
  /** Alternatif untuk halaman server: tautan ke halaman sebelumnya/berikutnya. */
  prevHref?: string;
  nextHref?: string;
}

/** Paginasi "1–10 dari 523" dengan Sebelumnya / Berikutnya. */
export function Pager({ from, to, total, hasPrev, hasNext, onPrev, onNext, prevHref, nextHref }: PagerProps) {
  return (
    <nav className={styles.pager} aria-label="Paginasi">
      <small className={styles.pagerText} aria-live="polite">
        {pagerText(from, to, total)}
      </small>
      <div className={styles.pagerActions}>
        <Button size="small" icon={<ChevronLeft size={15} aria-hidden="true" />} disabled={!hasPrev} onClick={onPrev} href={hasPrev ? prevHref : undefined}>
          Sebelumnya
        </Button>
        <Button size="small" disabled={!hasNext} onClick={onNext} href={hasNext ? nextHref : undefined}>
          Berikutnya
        </Button>
      </div>
    </nav>
  );
}
