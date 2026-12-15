"use client";

import Link from "next/link";
import { useRef, type KeyboardEvent } from "react";
import styles from "./Tabs.module.css";

export interface TabItem {
  value: string;
  label: string;
  /** Bila diisi, tab menjadi tautan (filter lewat URL). */
  href?: string;
}

export interface TabsProps {
  items: readonly TabItem[];
  value: string;
  onChange?: (value: string) => void;
  label: string;
  className?: string;
}

/** Tab segmented (filter daftar). role=tablist/tab, navigasi panah. */
export function Tabs({ items, value, onChange, label, className }: TabsProps) {
  const refs = useRef<(HTMLElement | null)[]>([]);
  function onKey(e: KeyboardEvent, i: number) {
    let j = i;
    if (e.key === "ArrowRight") j = (i + 1) % items.length;
    else if (e.key === "ArrowLeft") j = (i - 1 + items.length) % items.length;
    else if (e.key === "Home") j = 0;
    else if (e.key === "End") j = items.length - 1;
    else return;
    e.preventDefault();
    refs.current[j]?.focus();
  }
  return (
    <div className={[styles.tabs, className ?? ""].filter(Boolean).join(" ")} role="tablist" aria-label={label}>
      {items.map((it, i) => {
        const on = it.value === value;
        const common = {
          role: "tab" as const,
          "aria-selected": on,
          tabIndex: on ? 0 : -1,
          className: `${styles.tab} ${on ? styles.active : ""}`,
          onKeyDown: (e: KeyboardEvent) => onKey(e, i),
        };
        return it.href ? (
          <Link
            key={it.value}
            href={it.href}
            ref={(el) => {
              refs.current[i] = el;
            }}
            {...common}
          >
            {it.label}
          </Link>
        ) : (
          <button
            key={it.value}
            type="button"
            ref={(el) => {
              refs.current[i] = el;
            }}
            onClick={() => onChange?.(it.value)}
            {...common}
          >
            {it.label}
          </button>
        );
      })}
    </div>
  );
}
