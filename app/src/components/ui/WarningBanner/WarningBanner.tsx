import { ArrowRight, TriangleAlert } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import styles from "./WarningBanner.module.css";

export interface WarningBannerProps {
  children: ReactNode;
  /** Tautan tindak lanjut, mis. "/pengaturan". */
  href?: string;
  linkLabel?: string;
}

/** Pita kuning di atas judul halaman (mis. Meta terlambat). */
export function WarningBanner({ children, href, linkLabel = "Periksa" }: WarningBannerProps) {
  return (
    <div className={styles.warning} role="status">
      <TriangleAlert size={17} aria-hidden="true" />
      <span className={styles.text}>{children}</span>
      {href ? (
        <Link href={href} className={styles.link}>
          {linkLabel}
          <ArrowRight size={15} aria-hidden="true" />
        </Link>
      ) : null}
    </div>
  );
}
