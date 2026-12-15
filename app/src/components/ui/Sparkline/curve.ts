export type Pt = readonly [number, number];

const r = (n: number): number => Math.round(n * 100) / 100;

/** Kurva kubik seperti linePath prototipe (titik kontrol di 41% dan 59% tiap ruas). */
export function smoothPath(pts: readonly Pt[]): string {
  const first = pts[0];
  if (!first) return "";
  let d = `M${r(first[0])} ${r(first[1])}`;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1] as Pt;
    const b = pts[i] as Pt;
    const dx = b[0] - a[0];
    d += ` C${r(a[0] + dx * 0.41)} ${r(a[1])} ${r(a[0] + dx * 0.59)} ${r(b[1])} ${r(b[0])} ${r(b[1])}`;
  }
  return d;
}

/** Ubah deret nilai (tanpa null) menjadi titik pada kotak w×h. Deret datar digambar di tengah. */
export function valuesToPoints(values: readonly number[], w: number, h: number, min?: number, max?: number): Pt[] {
  if (values.length === 0) return [];
  const lo = min ?? Math.min(...values);
  const hi = max ?? Math.max(...values);
  const dx = values.length > 1 ? w / (values.length - 1) : 0;
  return values.map((v, i) => [i * dx, hi === lo ? h / 2 : h - (h * (v - lo)) / (hi - lo)] as Pt);
}

export const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
