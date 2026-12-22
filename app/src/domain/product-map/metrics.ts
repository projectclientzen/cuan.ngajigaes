// Angka Peta Produk dari peluang Alur B mentah. Populasi periode = peluang yang DITAWARI dalam periode;
// berminat, menang, omzet dan konversi dihitung pada populasi yang sama (konversi tidak bisa lebih dari 100%).

export interface MetricDeal {
  id: string;
  source: string;
  target: string;
  kind: string;
  /** Pertama kali masuk ditawari atau berminat. */
  offeredAt: Date | null;
  interestedAt: Date | null;
  won: boolean;
  value: number;
}

export interface Edge {
  source: string;
  target: string;
  kind: string;
}

export interface Numbers {
  owners: number;
  offered: number;
  interested: number;
  won: number;
  revenue: number;
  /** null bila belum ada yang ditawari. */
  conversion: number | null;
  queued: number;
}

export interface MetricInput {
  deals: readonly MetricDeal[];
  owners: ReadonlyMap<string, number>;
  /** Sisi yang menunggu karena prioritas atau batas frekuensi (satu entri per tawaran menunggu). */
  queued: readonly Edge[];
  from: Date;
  to: Date;
}

const edgeKey = (e: Edge): string => `${e.source}>${e.target}>${e.kind}`;

/** Angka untuk sekumpulan sisi; peluang dihitung sekali walau sisi yang sama muncul dua kali. */
export function numbersFor(edges: readonly Edge[], input: MetricInput): Numbers {
  const keys = new Set(edges.map(edgeKey));
  const cohort = input.deals.filter((d) => keys.has(edgeKey(d)) && d.offeredAt && d.offeredAt >= input.from && d.offeredAt < input.to);
  const won = cohort.filter((d) => d.won);
  return {
    owners: [...new Set(edges.map((e) => e.source))].reduce((n, s) => n + (input.owners.get(s) ?? 0), 0),
    offered: cohort.length,
    interested: cohort.filter((d) => d.interestedAt || d.won).length,
    won: won.length,
    revenue: won.reduce((n, d) => n + d.value, 0),
    conversion: cohort.length ? won.length / cohort.length : null,
    queued: input.queued.filter((q) => keys.has(edgeKey(q))).length,
  };
}
