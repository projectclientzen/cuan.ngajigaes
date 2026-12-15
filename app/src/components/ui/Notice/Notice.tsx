import { CircleAlert, Info, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import styles from "./Notice.module.css";

export interface NoticeProps {
  tone?: "info" | "amber" | "red";
  children: ReactNode;
  /** true: diumumkan pembaca layar saat muncul (role=status/alert). */
  live?: boolean;
  className?: string;
}

/** Kotak catatan dengan ikon. Amber = perhatian, merah = kesalahan. */
export function Notice({ tone = "info", children, live = false, className }: NoticeProps) {
  const Icon = tone === "info" ? Info : tone === "amber" ? TriangleAlert : CircleAlert;
  const role = live ? (tone === "red" ? "alert" : "status") : undefined;
  return (
    <div className={[styles.notice, styles[tone], className ?? ""].filter(Boolean).join(" ")} role={role}>
      <Icon size={17} aria-hidden="true" />
      <span>{children}</span>
    </div>
  );
}
