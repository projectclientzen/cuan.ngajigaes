"use client";

import { BookOpen } from "lucide-react";
import { useState, type CSSProperties } from "react";
import styles from "./ProductCover.module.css";

export interface ProductCoverProps {
  /** Warna sampul (hex). */
  color: string;
  /** Teks pendek di sampul (mis. "365"). Kosong = ikon buku. */
  label?: string;
  /** Gambar produk; kosong atau gagal dimuat = sampul warna. */
  src?: string;
  /** Nama produk, teks alternatif gambar. */
  alt?: string;
}

/** Sampul mini 31 × 41 px. Sampul warna bersifat dekoratif. */
export function ProductCover({ color, label, src, alt }: ProductCoverProps) {
  const [gagal, setGagal] = useState<string>();
  if (src && gagal !== src) {
    // eslint-disable-next-line @next/next/no-img-element -- gambar CDN luar, tanpa pengoptimal Next
    return <img className={styles.cover} src={src} alt={alt ?? ""} loading="lazy" referrerPolicy="no-referrer" onError={() => setGagal(src)} />;
  }
  return (
    <i className={styles.cover} style={{ "--book": color } as CSSProperties} aria-hidden="true">
      {label ? label : <BookOpen size={15} />}
      <small>✦</small>
    </i>
  );
}
