#!/usr/bin/env node
// Memilih backup yang dihapus menurut retensi harian/mingguan/bulanan. Tidak menyentuh penyimpanan; hanya membaca nama dari stdin
// dan mencetak nama yang BOLEH dihapus (satu per baris). Pemanggil yang menghapus.
//   ls ... | node retensi-backup.mjs [--daily 14] [--weekly 8] [--monthly 12] [--max-delete 50]
// Nama: <db>-<YYYYMMDDTHHMMSSZ>.dump.age (atau awalan tanpa ekstensi). Hari/minggu/bulan memakai UTC. Backup terbaru selalu disimpan.
// Aturan: simpan yang terbaru per hari untuk N hari terakhir yang punya backup, per minggu ISO untuk N minggu, per bulan untuk N bulan.
import { readFileSync } from "node:fs";

export function parseStamp(name) {
  const m = /-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z(?:\.|$)/.exec(name);
  if (!m) return null;
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]));
}

function isoWeekKey(d) {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const y0 = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((t - y0) / 86400000 + 1) / 7);
  return `${t.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

/** @returns {{keep: string[], remove: string[]}} nama dasar (tanpa ekstensi) */
export function plan(names, { daily = 14, weekly = 8, monthly = 12 } = {}) {
  const items = [...new Set(names.map((n) => n.replace(/\.(dump\.age|sha256|snapshot\.json)$/, "")))]
    .map((base) => ({ base, at: parseStamp(base) }))
    .filter((x) => x.at)
    .sort((a, b) => b.at - a.at);
  const keep = new Set();
  if (items[0]) keep.add(items[0].base);
  const take = (keyOf, limit) => {
    const seen = new Set();
    for (const it of items) {
      const k = keyOf(it.at);
      if (seen.has(k)) continue;
      if (seen.size >= limit) break;
      seen.add(k);
      keep.add(it.base);
    }
  };
  take((d) => d.toISOString().slice(0, 10), daily);
  take(isoWeekKey, weekly);
  take((d) => d.toISOString().slice(0, 7), monthly);
  return { keep: items.filter((i) => keep.has(i.base)).map((i) => i.base), remove: items.filter((i) => !keep.has(i.base)).map((i) => i.base) };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const arg = (n, d) => {
    const i = process.argv.indexOf(`--${n}`);
    return i > 0 ? Number(process.argv[i + 1]) : d;
  };
  const names = readFileSync(0, "utf8").split("\n").map((s) => s.trim()).filter(Boolean);
  const r = plan(names, { daily: arg("daily", 14), weekly: arg("weekly", 8), monthly: arg("monthly", 12) });
  const max = arg("max-delete", 50);
  if (r.remove.length > max) {
    console.error(`retensi: menolak menghapus ${r.remove.length} backup sekaligus (batas ${max}); periksa dulu`);
    process.exit(3);
  }
  for (const b of r.remove) console.log(b);
  console.error(`retensi: simpan ${r.keep.length}, hapus ${r.remove.length}`);
}
