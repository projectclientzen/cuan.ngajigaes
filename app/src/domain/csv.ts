// CSV aman untuk Excel (id-ID: pemisah titik koma, CRLF) dengan perlindungan CSV injection.

export const CSV_BOM = "﻿";
export type CsvCell = string | number | boolean | null | undefined;

const FORMULA_START = /^[=+\-@\t\r]/;

/** Sel diawali = + - @ tab CR diberi prefiks ' agar tidak dieksekusi sebagai rumus. Angka bertipe number tidak diubah. */
export function csvCell(v: CsvCell, delimiter = ";"): string {
  if (v === null || v === undefined) return "";
  let s = typeof v === "string" ? v : String(v);
  if (typeof v === "string" && FORMULA_START.test(s)) s = "'" + s;
  // Kutip hanya bila perlu (RFC 4180), supaya pemisah, kutip dan baris baru tidak merusak kolom.
  return s.includes(delimiter) || /["\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
}

export function toCsv(rows: ReadonlyArray<ReadonlyArray<CsvCell>>, delimiter = ";"): string {
  return rows.map((r) => r.map((c) => csvCell(c, delimiter)).join(delimiter)).join("\r\n") + "\r\n";
}
