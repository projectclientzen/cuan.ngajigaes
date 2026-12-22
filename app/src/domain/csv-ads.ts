// Parser CSV ekspor Ads Manager untuk impor cadangan (Brief Hermes H08, PRD 18). Murni dan ketat:
//  - butuh kolom ID iklan: iklan TIDAK pernah dicocokkan lewat nama,
//  - batas ukuran dan jumlah baris,
//  - nominal desimal ketat, tanggal ISO, tidak ada rumus yang dieksekusi.
import { isIsoDate } from "./metrics";

export const CSV_MAX_BYTES = 1_000_000;
export const CSV_MAX_ROWS = 20_000;

export interface CsvAdRow {
  adExt: string;
  date: string;
  spend: string;
  impressions: number | null;
  linkClicks: number | null;
  line: number;
}

export interface CsvParseResult {
  rows: CsvAdRow[];
  errors: string[];
  /** Tanggal terkecil dan terbesar pada berkas; null bila kosong. */
  range: { from: string; to: string } | null;
}

const ALIASES: Record<"ad" | "date" | "spend" | "impr" | "clicks" | "currency", string[]> = {
  ad: ["ad id", "id iklan", "ad_id"],
  date: ["day", "hari", "reporting starts", "date", "tanggal", "date_start"],
  spend: ["amount spent", "jumlah yang dibelanjakan", "spend", "belanja", "amount spent (idr)", "jumlah yang dibelanjakan (idr)"],
  impr: ["impressions", "impresi"],
  clicks: ["link clicks", "klik tautan", "inline_link_clicks", "inline link clicks"],
  currency: ["currency", "mata uang"],
};

/** CSV RFC 4180 minimal: kutip ganda, pemisah (bawaan koma), baris baru. */
export function parseCsv(text: string, delimiter = ","): string[][] {
  const out: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (q) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else q = false;
      } else cell += c;
    } else if (c === '"') q = true;
    else if (c === delimiter) {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      cell = "";
      if (row.some((x) => x.trim() !== "")) out.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim() !== "")) out.push(row);
  return out;
}

const norm = (s: string) => s.replace(/^﻿/, "").trim().toLowerCase();

export function parseAdsCsv(text: string, accountCurrency: string): CsvParseResult {
  const errors: string[] = [];
  if (Buffer.byteLength(text, "utf8") > CSV_MAX_BYTES) return { rows: [], errors: ["Berkas melebihi 1 MB."], range: null };
  const table = parseCsv(text);
  if (table.length < 2) return { rows: [], errors: ["Berkas kosong atau tanpa baris data."], range: null };
  if (table.length - 1 > CSV_MAX_ROWS) return { rows: [], errors: [`Baris melebihi ${CSV_MAX_ROWS}.`], range: null };
  const header = table[0]!.map(norm);
  const col = (k: keyof typeof ALIASES): number => header.findIndex((h) => ALIASES[k].includes(h));
  const idx = { ad: col("ad"), date: col("date"), spend: col("spend"), impr: col("impr"), clicks: col("clicks"), currency: col("currency") };
  if (idx.ad < 0) errors.push("Kolom ID iklan wajib ada (Ad ID). Iklan tidak boleh dicocokkan lewat nama.");
  if (idx.date < 0) errors.push("Kolom tanggal harian wajib ada (Day).");
  if (idx.spend < 0) errors.push("Kolom belanja wajib ada (Amount spent).");
  if (errors.length) return { rows: [], errors, range: null };

  const rows: CsvAdRow[] = [];
  const seen = new Set<string>();
  for (let i = 1; i < table.length; i++) {
    const r = table[i]!;
    const line = i + 1;
    const ad = (r[idx.ad] ?? "").trim();
    const date = (r[idx.date] ?? "").trim();
    const spend = (r[idx.spend] ?? "").trim();
    if (!/^\d+$/.test(ad)) {
      errors.push(`Baris ${line}: ID iklan bukan digit.`);
      continue;
    }
    if (!isIsoDate(date)) {
      errors.push(`Baris ${line}: tanggal harus YYYY-MM-DD.`);
      continue;
    }
    if (!/^\d+(\.\d{1,4})?$/.test(spend)) {
      errors.push(`Baris ${line}: belanja harus angka desimal tanpa pemisah ribuan.`);
      continue;
    }
    if (idx.currency >= 0) {
      const cur = (r[idx.currency] ?? "").trim().toUpperCase();
      if (cur && cur !== accountCurrency) {
        errors.push(`Baris ${line}: mata uang ${cur} berbeda dari akun ${accountCurrency}.`);
        continue;
      }
    }
    const num = (k: number): number | null | "bad" => {
      if (k < 0) return null;
      const v = (r[k] ?? "").trim();
      if (v === "") return null;
      return /^\d+$/.test(v) ? Number(v) : "bad";
    };
    const impressions = num(idx.impr);
    const linkClicks = num(idx.clicks);
    if (impressions === "bad" || linkClicks === "bad") {
      errors.push(`Baris ${line}: impresi/klik harus bilangan bulat.`);
      continue;
    }
    const key = `${ad}|${date}`;
    if (seen.has(key)) {
      errors.push(`Baris ${line}: iklan ${ad} pada ${date} muncul dua kali.`);
      continue;
    }
    seen.add(key);
    rows.push({ adExt: ad, date, spend, impressions, linkClicks, line });
  }
  if (rows.length === 0 && errors.length === 0) errors.push("Tidak ada baris valid.");
  const dates = rows.map((x) => x.date).sort();
  return { rows, errors, range: dates.length ? { from: dates[0]!, to: dates[dates.length - 1]! } : null };
}
