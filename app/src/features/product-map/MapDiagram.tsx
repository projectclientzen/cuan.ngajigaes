"use client";

import { num, rp, pct } from "@/domain/format";
import type { Numbers } from "@/domain/product-map/metrics";
import { OFFER_KIND_LABEL } from "@/domain/product-map/types";
import type { RungDto } from "@/types/product-map";
import styles from "./map.module.css";

export const durationLabel = (hours: number): string => (hours === 0 ? "langsung" : hours % 24 === 0 ? `${hours / 24} hari` : `${hours} jam`);

/** Ringkasan satu baris untuk garis/kartu. Pengamat tidak menerima jeda dan prioritas. */
export function rungLabel(r: RungDto): string {
  return [OFFER_KIND_LABEL[r.kind], r.delay_hours === null ? null : durationLabel(r.delay_hours), r.priority === null ? null : `prioritas ${r.priority}`, r.active ? null : "nonaktif"].filter(Boolean).join(" · ");
}

/** Konversi disimpan sebagai pecahan 0..1. */
export const conversionLabel = (n: Numbers): string => (n.conversion === null ? "Belum ada" : pct(n.conversion * 100));

export const numbersLabel = (n: Numbers): string => `${num(n.offered)} ditawari · ${num(n.won)} menang${n.conversion === null ? "" : ` (${conversionLabel(n)})`}`;

export const numbersList = (n: Numbers): [string, string][] => [
  ["Pemilik produk asal", num(n.owners)],
  ["Antre", num(n.queued)],
  ["Ditawari", num(n.offered)],
  ["Berminat", num(n.interested)],
  ["Menang", num(n.won)],
  ["Konversi", n.conversion === null ? "Belum ada tawaran" : conversionLabel(n)],
  ["Pendapatan", rp(n.revenue)],
];

// Empat kolom (tangga tiga langkah) muat tanpa gulir pada lebar 1440.
const NODE_W = 160;
const NODE_H = 74;
const GAP_X = 142;
const ROW = 112;
const PAD = 14;

/** Kolom = jalur terpanjang dari produk paling awal. Garis penutup siklus (hanya ada di draf) tidak ikut menentukan kolom. */
export function layout(rungs: RungDto[]): { nodes: { id: string; name: string; x: number; y: number }[]; back: ReadonlySet<string>; w: number; h: number } {
  const names = new Map<string, string>();
  for (const r of rungs) {
    names.set(r.source, r.source_name);
    names.set(r.target, r.target_name);
  }
  const back = new Set<string>();
  const seen = new Set<string>();
  const path = new Set<string>();
  const visit = (id: string) => {
    seen.add(id);
    path.add(id);
    for (const r of rungs) {
      if (r.source !== id) continue;
      if (path.has(r.target)) back.add(r.key);
      else if (!seen.has(r.target)) visit(r.target);
    }
    path.delete(id);
  };
  for (const id of names.keys()) if (!seen.has(id)) visit(id);

  const level = new Map([...names.keys()].map((id) => [id, 0]));
  for (let i = 0; i < names.size; i++) {
    for (const r of rungs) if (!back.has(r.key)) level.set(r.target, Math.max(level.get(r.target)!, level.get(r.source)! + 1));
  }
  const rows = new Map<number, number>();
  const nodes = [...names].map(([id, name]) => {
    const l = level.get(id)!;
    const row = rows.get(l) ?? 0;
    rows.set(l, row + 1);
    return { id, name, x: PAD + l * (NODE_W + GAP_X), y: PAD + row * ROW };
  });
  // Garis balik lewat di bawah simpul, jadi butuh satu baris tambahan.
  return { nodes, back, w: Math.max(0, ...nodes.map((n) => n.x + NODE_W)) + PAD, h: Math.max(0, ...nodes.map((n) => n.y + NODE_H)) + PAD + (back.size ? ROW : 0) };
}

interface Props {
  rungs: RungDto[];
  bad: ReadonlySet<string>;
  onSelect: (key: string) => void;
  label: string;
}

/** Desktop dan tablet: diagram. Ponsel: daftar bertingkat (CSS menampilkan salah satu). */
export function MapDiagram({ rungs, bad, onSelect, label }: Props) {
  const { nodes, back, w, h } = layout(rungs);
  const at = new Map(nodes.map((n) => [n.id, n]));
  const targets = new Set(rungs.map((r) => r.target));
  const roots = nodes.filter((n) => !targets.has(n.id));
  const start = roots.length ? roots : nodes.slice(0, 1);
  // shortcut: beberapa garis balik bisa berbagi posisi; cukup karena siklus selalu ditolak saat aktivasi.
  const under = (a: { y: number }, b: { y: number }) => Math.max(a.y, b.y) + NODE_H + 48;

  const branch = (id: string, path: ReadonlySet<string>) => (
    <ul className={styles.tree}>
      {rungs.filter((r) => r.source === id).map((r) => (
        <li key={r.key}>
          <button type="button" className={`${styles.card} ${bad.has(r.key) ? styles.bad : ""}`} onClick={() => onSelect(r.key)}>
            <b>{r.target_name}</b>
            <small>{rungLabel(r)}</small>
            <small>{numbersLabel(r.numbers)}</small>
            {bad.has(r.key) ? <small className={styles.err}>Perlu diperbaiki</small> : null}
          </button>
          {path.has(r.target) ? null : branch(r.target, new Set([...path, r.target]))}
        </li>
      ))}
    </ul>
  );

  return (
    <>
      <div className={styles.view} role="group" aria-label={label} tabIndex={0}>
        <div className={styles.canvas} style={{ width: w, height: h }}>
          <svg width={w} height={h} className={styles.lines} aria-hidden="true">
            <defs>
              <marker id="arah-peta" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="8" markerHeight="8" orient="auto">
                <path d="M0 0L8 4L0 8z" fill="#5f8d80" />
              </marker>
            </defs>
            {rungs.map((r) => {
              const a = at.get(r.source)!;
              const b = at.get(r.target)!;
              const x1 = a.x + NODE_W;
              const y1 = a.y + NODE_H / 2;
              const x2 = b.x;
              const y2 = b.y + NODE_H / 2;
              const mx = (x1 + x2) / 2;
              const low = under(a, b);
              const d = back.has(r.key)
                ? `M${a.x + NODE_W / 2} ${a.y + NODE_H} C${a.x + NODE_W / 2} ${low} ${b.x + NODE_W / 2} ${low} ${b.x + NODE_W / 2} ${b.y + NODE_H}`
                : `M${x1} ${y1} C${mx} ${y1} ${mx} ${y2} ${x2} ${y2}`;
              return <path key={r.key} d={d} fill="none" stroke={bad.has(r.key) ? "#c8553d" : "#5f8d80"} strokeWidth="1.6" strokeDasharray={r.active ? undefined : "5 4"} markerEnd="url(#arah-peta)" />;
            })}
          </svg>
          {nodes.map((n) => {
            const out = rungs.find((r) => r.source === n.id);
            return (
              <div key={n.id} className={styles.node} style={{ left: n.x, top: n.y, width: NODE_W, height: NODE_H }}>
                <b>{n.name}</b>
                {out ? <small>{num(out.numbers.owners)} pemilik</small> : null}
              </div>
            );
          })}
          {rungs.map((r) => {
            const a = at.get(r.source)!;
            const b = at.get(r.target)!;
            return (
              // Label diletakkan di kolom antara, sejajar tujuan, agar dua cabang tidak saling menimpa.
              <button key={r.key} type="button" className={`${styles.edge} ${bad.has(r.key) ? styles.bad : ""}`} style={back.has(r.key) ? { left: (a.x + b.x + NODE_W) / 2, top: under(a, b) } : { left: b.x - GAP_X / 2, top: (a.y + 3 * b.y) / 4 + NODE_H / 2 }} onClick={() => onSelect(r.key)} aria-label={`${r.source_name} ke ${r.target_name}: ${rungLabel(r)}. ${numbersLabel(r.numbers)}`}>
                <span>{OFFER_KIND_LABEL[r.kind]}{r.priority === null ? "" : ` · P${r.priority}`}</span>
                {r.delay_hours === null ? null : <span>{durationLabel(r.delay_hours)}</span>}
                <small>{num(r.numbers.offered)} tawar · {num(r.numbers.won)} menang</small>
              </button>
            );
          })}
        </div>
      </div>
      <div className={styles.mobile}>
        {start.map((n) => (
          <section key={n.id} aria-label={n.name}>
            <h3>{n.name}</h3>
            {branch(n.id, new Set([n.id]))}
          </section>
        ))}
      </div>
    </>
  );
}
