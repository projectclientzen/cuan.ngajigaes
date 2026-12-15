"use client";

import { CalendarDays, Check, ChevronDown } from "lucide-react";
import { useState } from "react";
import { Button } from "../Button/Button";
import { Dialog } from "../Dialog/Dialog";
import styles from "./DateFilter.module.css";

export interface DateRangeOption {
  /** Teks persis, mis. "1 – 15 Des 2026". */
  label: string;
  /** YYYY-MM-DD (WIB). */
  from: string;
  to: string;
}

export interface DateFilterProps {
  options: readonly DateRangeOption[];
  value: { from: string; to: string };
  onChange: (option: DateRangeOption) => void;
}

/** Tombol periode yang membuka dialog pilihan preset. */
export function DateFilter({ options, value, onChange }: DateFilterProps) {
  const [open, setOpen] = useState(false);
  const selected = options.find((o) => o.from === value.from && o.to === value.to);
  const label = selected?.label ?? `${value.from} – ${value.to}`;
  return (
    <>
      <Button
        icon={<CalendarDays size={17} aria-hidden="true" />}
        iconAfter={<ChevronDown size={15} aria-hidden="true" />}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        {label}
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title="Pilih periode">
        <ul className={styles.list}>
          {options.map((o) => {
            const on = o === selected;
            return (
              <li key={`${o.from}_${o.to}`}>
                <button
                  type="button"
                  className={`${styles.opt} ${on ? styles.on : ""}`}
                  aria-current={on ? "true" : undefined}
                  onClick={() => {
                    setOpen(false);
                    if (!on) onChange(o);
                  }}
                >
                  <span>{o.label}</span>
                  {on ? <Check size={16} aria-hidden="true" /> : null}
                </button>
              </li>
            );
          })}
        </ul>
        <small>Periode pembanding otomatis memakai jumlah hari yang sama sebelum periode ini.</small>
      </Dialog>
    </>
  );
}
