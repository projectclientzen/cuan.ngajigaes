"use client";

import { Check, ChevronDown } from "lucide-react";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import styles from "./MetricPicker.module.css";

export interface MetricOption {
  value: string;
  label: string;
}

export interface MetricPickerProps {
  options: readonly MetricOption[];
  value: string;
  onChange: (value: string) => void;
  /** Nama aksesibel daftar, mis. "Pilih metrik tren". */
  label?: string;
}

/** Tombol kecil dengan daftar pilihan metrik (listbox). */
export function MetricPicker({ options, value, onChange, label = "Pilih metrik tren" }: MetricPickerProps) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const items = useRef<(HTMLButtonElement | null)[]>([]);
  const listId = useId();
  const current = options.find((o) => o.value === value) ?? options[0];

  useEffect(() => {
    if (!open) return;
    const idx = Math.max(0, options.findIndex((o) => o.value === value));
    items.current[idx]?.focus();
    const off = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", off);
    return () => document.removeEventListener("pointerdown", off);
  }, [open, options, value]);

  function close(refocus: boolean) {
    setOpen(false);
    if (refocus) btn.current?.focus();
  }

  function onKey(e: KeyboardEvent<HTMLDivElement>) {
    const i = items.current.findIndex((el) => el === document.activeElement);
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      items.current[(i + 1) % options.length]?.focus();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      items.current[(i - 1 + options.length) % options.length]?.focus();
    } else if (e.key === "Tab") setOpen(false);
  }

  return (
    <div className={styles.root} ref={root}>
      <button
        ref={btn}
        type="button"
        className={styles.btn}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => setOpen((o) => !o)}
      >
        {current?.label}
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      {open ? (
        <div id={listId} role="listbox" aria-label={label} className={styles.list} onKeyDown={onKey}>
          {options.map((o, i) => (
            <button
              key={o.value}
              ref={(el) => {
                items.current[i] = el;
              }}
              type="button"
              role="option"
              aria-selected={o.value === value}
              className={`${styles.opt} ${o.value === value ? styles.on : ""}`}
              onClick={() => {
                onChange(o.value);
                close(true);
              }}
            >
              <span>{o.label}</span>
              {o.value === value ? <Check size={14} aria-hidden="true" /> : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
