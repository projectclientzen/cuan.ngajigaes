"use client";

import { CalendarDays, Check, ChevronDown } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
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
  /** Teks tombol; bawaan label preset terpilih. */
  label?: string;
  /** Bila diisi, dialog menawarkan "Pilih tanggal" (rentang sendiri). */
  custom?: CustomRange;
}

export interface CustomRange {
  min: string;
  max: string;
  /** Pesan galat, atau null bila rentang sah. */
  validate: (from: string, to: string) => string | null;
}

/** Tombol periode yang membuka dialog pilihan preset. */
export function DateFilter({ options, value, onChange, label: text, custom }: DateFilterProps) {
  const [open, setOpen] = useState(false);
  const selected = options.find((o) => o.from === value.from && o.to === value.to);
  const label = text ?? selected?.label ?? `${value.from} – ${value.to}`;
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
              <li key={o.label}>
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
        {custom ? (
          <CustomForm
            range={custom}
            value={value}
            active={!selected}
            onApply={(from, to) => {
              setOpen(false);
              if (from !== value.from || to !== value.to) onChange({ label: "", from, to });
            }}
          />
        ) : null}
        <small>Periode pembanding otomatis memakai jumlah hari yang sama sebelum periode ini.</small>
      </Dialog>
    </>
  );
}

/** Dipasang ulang tiap dialog dibuka, jadi isian selalu mulai dari periode aktif. */
function CustomForm({ range, value, active, onApply }: { range: CustomRange; value: { from: string; to: string }; active: boolean; onApply: (from: string, to: string) => void }) {
  const [shown, setShown] = useState(active);
  const [from, setFrom] = useState(value.from);
  const [to, setTo] = useState(value.to);
  const [error, setError] = useState<string | null>(null);
  const id = useId();

  function submit(e: FormEvent) {
    e.preventDefault();
    const message = range.validate(from, to);
    setError(message);
    if (!message) onApply(from, to);
  }

  const field = (name: "Dari" | "Sampai", val: string, set: (v: string) => void) => (
    <label className={styles.field}>
      {name}
      <input
        type="date"
        value={val}
        min={range.min}
        max={range.max}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-err` : undefined}
        onChange={(e) => {
          set(e.target.value);
          setError(null);
        }}
      />
    </label>
  );

  return (
    <div className={styles.custom}>
      <button type="button" className={`${styles.opt} ${active ? styles.on : ""}`} aria-expanded={shown} aria-controls={`${id}-form`} aria-current={active ? "true" : undefined} onClick={() => setShown(!shown)}>
        <span>Pilih tanggal</span>
        <ChevronDown size={16} aria-hidden="true" />
      </button>
      <form id={`${id}-form`} className={styles.form} hidden={!shown} noValidate onSubmit={submit}>
        {field("Dari", from, setFrom)}
        {field("Sampai", to, setTo)}
        {error ? (
          <p id={`${id}-err`} className={styles.error} role="alert">
            {error}
          </p>
        ) : null}
        <Button variant="primary" type="submit" wide className={styles.apply}>
          Terapkan
        </Button>
      </form>
    </div>
  );
}
