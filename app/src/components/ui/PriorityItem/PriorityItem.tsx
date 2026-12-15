import { ChevronRight } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import styles from "./PriorityItem.module.css";

export interface PriorityItemProps {
  icon: ReactNode;
  tone: "amber" | "red" | "blue";
  title: string;
  sub: string;
  href: string;
}

/** Baris "Perlu perhatian": ikon tint, judul, keterangan, chevron. */
export function PriorityItem({ icon, tone, title, sub, href }: PriorityItemProps) {
  return (
    <Link href={href} className={styles.item}>
      <i className={`${styles.tint} ${styles[tone]}`} aria-hidden="true">
        {icon}
      </i>
      <span className={styles.text}>
        <b>{title}</b>
        <small>{sub}</small>
      </span>
      <ChevronRight size={15} className={styles.chev} aria-hidden="true" />
    </Link>
  );
}
