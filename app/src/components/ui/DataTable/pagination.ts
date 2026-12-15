export interface PageWindow {
  from: number;
  to: number;
  total: number;
  hasPrev: boolean;
  hasNext: boolean;
  /** "1–10 dari 523" (en dash, tanpa spasi di sekitar tanda). */
  text: string;
}

/** Jendela halaman berbasis nomor (0-based). */
export function pageWindow(page: number, pageSize: number, total: number): PageWindow {
  const t = Math.max(0, Math.floor(total));
  const size = Math.max(1, Math.floor(pageSize));
  const p = Math.max(0, Math.floor(page));
  const from = t === 0 ? 0 : Math.min(t, p * size + 1);
  const to = Math.min(t, (p + 1) * size);
  return { from, to, total: t, hasPrev: p > 0 && t > 0, hasNext: t > (p + 1) * size, text: pagerText(from, to, t) };
}

export function pagerText(from: number, to: number, total: number): string {
  const f = (n: number) => n.toLocaleString("id-ID");
  return total === 0 ? "0 dari 0" : `${f(from)}–${f(to)} dari ${f(total)}`;
}
