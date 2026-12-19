import { ChevronRight } from "lucide-react";
import Link from "next/link";
import type { CSSProperties, ReactNode } from "react";
import { EmptyState } from "../EmptyState/EmptyState";
import { Skeleton } from "../Skeleton/Skeleton";
import styles from "./DataTable.module.css";

export type HideBelow = 1100 | 900 | 767 | 400;

export interface Column<T> {
  key: string;
  header: ReactNode;
  cell: (row: T) => ReactNode;
  /** Lebar trek grid, mis. "1fr", "15%", "90px". Default "1fr". */
  width?: string;
  /** Lebar berbeda pada breakpoint tertentu. */
  widths?: Partial<Record<900 | 767 | 400, string>>;
  /** Default: kolom pertama rata kiri, sisanya rata kanan (angka tabular). */
  align?: "start" | "end";
  /** Sembunyikan kolom pada layar selebar ≤ nilai ini (px). */
  hideBelow?: HideBelow;
  /**
   * Pada layar selebar ≤ nilai ini (px) kolom tidak punya trek sendiri: selnya turun ke baris kedua di bawah sel pertama.
   * Dipakai agar informasi penting (mis. status saran) tetap tampil di ponsel tanpa menambah kolom. Header disembunyikan.
   */
  stackBelow?: 767;
}

export interface DataTableProps<T> {
  /** Nama tabel untuk pembaca layar. */
  caption: string;
  columns: readonly Column<T>[];
  rows: readonly T[];
  getKey: (row: T) => string;
  /** Baris menjadi tautan (tautan di sel pertama, area klik seluruh baris). */
  getHref?: (row: T) => string;
  /** Alternatif tombol bila bukan navigasi (hanya dari komponen klien). */
  onRowClick?: (row: T) => void;
  /** Panah di ujung baris tautan (default true). Tabel iklan tanpa panah. */
  chevron?: boolean;
  /** Padding vertikal baris 19 px (tabel iklan). */
  tall?: boolean;
  loading?: boolean;
  empty?: ReactNode;
  className?: string;
}

const BPS = [1100, 900, 767, 400] as const;

function tracks<T>(cols: readonly Column<T>[], bp: number | null, chevron: boolean): string {
  const vis = cols.filter((c) => !(c.hideBelow != null && bp != null && bp <= c.hideBelow) && !(c.stackBelow != null && bp != null && bp <= c.stackBelow));
  const widths = vis.map((c) => {
    const w = c.widths;
    if (bp == null || !w) return c.width ?? "1fr";
    // lebar terdekat yang berlaku: 400 → 767 → 900
    const order: (900 | 767 | 400)[] = [400, 767, 900];
    for (const k of order) if (bp <= k && w[k]) return w[k] as string;
    return c.width ?? "1fr";
  });
  const showChevron = chevron && !(bp != null && bp <= 767);
  if (showChevron) widths.push(bp != null && bp <= 900 ? "10px" : "16px");
  return widths.join(" ");
}

/** Tabel semantik (<table>) bergaya grid seperti .tr prototipe. */
export function DataTable<T>({ caption, columns, rows, getKey, getHref, onRowClick, chevron = true, tall, loading, empty, className }: DataTableProps<T>) {
  const interactive = Boolean(getHref || onRowClick);
  const showChev = interactive && chevron;
  const vars: Record<string, string> = { "--cols": tracks(columns, null, showChev) };
  for (const bp of BPS) vars[`--cols-${bp}`] = tracks(columns, bp, showChev);
  const style = vars as CSSProperties;
  const hideAttr = (c: Column<T>) => (c.hideBelow ? String(c.hideBelow) : undefined);
  // header kolom bertumpuk disembunyikan (selnya menjadi baris kedua sel pertama); sel diberi data-stack
  const headAttr = (c: Column<T>) => hideAttr(c) ?? (c.stackBelow ? String(c.stackBelow) : undefined);
  const stackAttr = (c: Column<T>) => (c.stackBelow ? String(c.stackBelow) : undefined);
  const alignOf = (c: Column<T>, i: number) => (c.align ?? (i === 0 ? "start" : "end")) === "end";

  return (
    <div className={[styles.wrap, className ?? ""].filter(Boolean).join(" ")} style={style}>
      <table className={styles.table} role="table">
        <caption className={styles.caption}>{caption}</caption>
        <thead role="rowgroup">
          <tr role="row" className={`${styles.row} ${styles.head}`}>
            {columns.map((c, i) => (
              <th key={c.key} role="columnheader" scope="col" className={alignOf(c, i) ? styles.end : undefined} data-hide={headAttr(c)}>
                {c.header}
              </th>
            ))}
            {showChev ? <th role="columnheader" scope="col" className={styles.chev} aria-hidden="true" /> : null}
          </tr>
        </thead>
        <tbody role="rowgroup">
          {loading
            ? Array.from({ length: 4 }, (_, r) => (
                <tr key={r} role="row" className={`${styles.row} ${tall ? styles.tall : ""}`} aria-hidden="true">
                  {columns.map((c, i) => (
                    <td key={c.key} role="cell" className={alignOf(c, i) ? styles.end : undefined} data-hide={hideAttr(c)} data-stack={stackAttr(c)}>
                      <Skeleton width={i === 0 ? "70%" : "60%"} height={14} />
                    </td>
                  ))}
                  {showChev ? <td role="cell" className={styles.chev} /> : null}
                </tr>
              ))
            : rows.map((row) => {
                const href = getHref?.(row);
                return (
                  <tr key={getKey(row)} role="row" className={`${styles.row} ${tall ? styles.tall : ""} ${interactive ? styles.link : ""}`}>
                    {columns.map((c, i) => {
                      const content = c.cell(row);
                      return (
                        <td key={c.key} role="cell" className={alignOf(c, i) ? styles.end : undefined} data-hide={hideAttr(c)} data-stack={stackAttr(c)}>
                          {i === 0 && href ? (
                            <Link href={href} className={styles.stretch}>
                              {content}
                            </Link>
                          ) : i === 0 && onRowClick ? (
                            <button type="button" className={styles.stretch} onClick={() => onRowClick(row)}>
                              {content}
                            </button>
                          ) : (
                            content
                          )}
                        </td>
                      );
                    })}
                    {showChev ? (
                      <td role="cell" className={styles.chev} aria-hidden="true">
                        <ChevronRight size={15} />
                      </td>
                    ) : null}
                  </tr>
                );
              })}
        </tbody>
      </table>
      {!loading && rows.length === 0 ? (empty ?? <EmptyState message="Belum ada data untuk ditampilkan." />) : null}
    </div>
  );
}
