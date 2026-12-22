// Impor tag kontak dari CSV (spesifikasi after-sales: penanda hadir webinar). Murni: dipakai demo dan PostgreSQL.
import { parseCsv } from "./csv-ads";
import { TAG_PATTERN } from "./pipeline/config";

export const TAG_CSV_MAX_BYTES = 200_000;
export const TAG_CSV_MAX_ROWS = 5_000;

export interface TagImportRow {
  row: number;
  contact: string;
  tag: string;
}

/** Kolom wajib: kontak (ID kontak atau ID pelanggan) dan tag. Pemisah koma atau titik koma. */
export function parseTagCsv(text: string): { ok: true; rows: TagImportRow[] } | { ok: false; error: string } {
  // PostgreSQL menolak NUL: berkas UTF-16 atau biner dijawab jelas, bukan 500.
  if (text.includes("\0")) return { ok: false, error: "Berkas bukan teks CSV (simpan sebagai CSV UTF-8)." };
  const clean = text.replace(/^﻿/, "");
  const header = clean.split(/\r?\n/, 1)[0] ?? "";
  const table = parseCsv(clean, header.includes(";") && !header.includes(",") ? ";" : ",");
  const names = (table[0] ?? []).map((c) => c.trim().toLowerCase());
  const contactAt = names.findIndex((n) => n === "contact_id" || n === "kontak" || n === "id");
  const tagAt = names.indexOf("tag");
  if (contactAt < 0 || tagAt < 0) return { ok: false, error: "Baris judul harus memuat kolom contact_id dan tag." };
  const body = table.slice(1);
  if (body.length === 0) return { ok: false, error: "Tidak ada baris data." };
  if (body.length > TAG_CSV_MAX_ROWS) return { ok: false, error: `Maksimal ${TAG_CSV_MAX_ROWS} baris per impor.` };
  return { ok: true, rows: body.map((c, i) => ({ row: i + 2, contact: (c[contactAt] ?? "").trim(), tag: (c[tagAt] ?? "").trim().toLowerCase() })) };
}

export interface TagImportSummary {
  total: number;
  /** Baris yang akan (atau sudah) menambah tag. */
  to_add: number;
  already: number;
  unmatched_count: number;
  /** Maksimal 100 baris pertama. */
  unmatched: (TagImportRow & { reason: string })[];
}

/** ID pelanggan peka huruf besar; UUID yang ditempel dari spreadsheet boleh huruf besar. */
export function tagImportResult(rows: readonly TagImportRow[], find: (contact: string) => { id: string; tags: ReadonlySet<string> } | null): { add: { contactId: string; tag: string }[]; summary: TagImportSummary } {
  const add = new Map<string, { contactId: string; tag: string }>();
  const unmatched: (TagImportRow & { reason: string })[] = [];
  let already = 0;
  for (const r of rows) {
    const c = TAG_PATTERN.test(r.tag) ? (find(r.contact) ?? find(r.contact.toLowerCase())) : null;
    if (!c) {
      unmatched.push({ ...r, reason: TAG_PATTERN.test(r.tag) ? "Kontak tidak ditemukan" : "Format tag tidak sah" });
      continue;
    }
    const key = `${c.id}>${r.tag}`;
    if (c.tags.has(r.tag) || add.has(key)) already++;
    else add.set(key, { contactId: c.id, tag: r.tag });
  }
  return { add: [...add.values()], summary: { total: rows.length, to_add: add.size, already, unmatched_count: unmatched.length, unmatched: unmatched.slice(0, 100) } };
}
