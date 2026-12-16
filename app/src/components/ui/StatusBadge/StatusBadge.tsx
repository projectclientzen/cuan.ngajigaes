import type { ReactNode } from "react";
import type { AdEvaluationInput, BadgeTone } from "./status";
import { evaluationBadge, suggestionBadge } from "./status";
import styles from "./StatusBadge.module.css";

export interface StatusBadgeProps {
  tone?: BadgeTone;
  icon?: ReactNode;
  children: ReactNode;
  /** Penjelasan tambahan (tooltip). */
  title?: string;
  className?: string;
}

/** Lencana status. Teks wajib; warna hanya penguat. */
export function StatusBadge({ tone = "gray", icon, children, title, className }: StatusBadgeProps) {
  return (
    <span className={[styles.badge, styles[tone], className ?? ""].filter(Boolean).join(" ")} title={title}>
      {icon}
      {children}
    </span>
  );
}

export function EvaluationBadge({ evaluation }: { evaluation: AdEvaluationInput | string }) {
  const b = evaluationBadge(evaluation);
  return <StatusBadge tone={b.tone}>{b.label}</StatusBadge>;
}

export function SuggestionBadge({ action }: { action: string }) {
  const b = suggestionBadge(action);
  return <StatusBadge tone={b.tone}>{b.label}</StatusBadge>;
}
