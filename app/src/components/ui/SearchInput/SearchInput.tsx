"use client";

import { Search } from "lucide-react";
import type { InputHTMLAttributes } from "react";
import styles from "./SearchInput.module.css";

export interface SearchInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "onChange" | "type" | "className" | "aria-label"> {
  /** Nama aksesibel (juga placeholder bila placeholder kosong). */
  label: string;
  onChange?: (value: string) => void;
  className?: string;
}

/** Kolom cari dengan ikon (label .find). */
export function SearchInput({ label, onChange, className, placeholder, ...rest }: SearchInputProps) {
  return (
    <label className={[styles.find, className ?? ""].filter(Boolean).join(" ")}>
      <Search size={17} aria-hidden="true" />
      <input type="search" aria-label={label} placeholder={placeholder ?? label} onChange={(e) => onChange?.(e.target.value)} {...rest} />
    </label>
  );
}
