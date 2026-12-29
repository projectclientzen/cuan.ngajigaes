// Ringkasan bentuk payload webhook WooWa yang sudah tersimpan tersamar (woowa_inbound). HANYA BACA.
// Tanpa nomor, nama atau isi pesan: yang tersimpan hanya kunci dan jenis/panjang nilai.
//   npm run woowa:bentuk [-- --hari 7]
import { parseArgs } from "node:util";
import { closePool, getPool } from "../src/server/db/pool";

/** Jalur daun unik, mis. `data[].msg_id`. */
export function jalur(v: unknown, awal = ""): string[] {
  if (Array.isArray(v)) return v.length ? v.flatMap((x) => jalur(x, `${awal}[]`)) : [`${awal}[]`];
  const isi = v !== null && typeof v === "object" ? Object.entries(v) : [];
  return isi.length ? isi.flatMap(([k, x]) => jalur(x, awal ? `${awal}.${k}` : k)) : [awal || "(akar)"];
}

const ENUM_KEYS = ["type", "direction", "message_type", "group_flag"];

export function ringkas(baris: { outcome: string; shape: unknown; received_at: Date }[]): string[] {
  if (!baris.length) return ["Belum ada event."];
  const urut = [...baris].sort((a, b) => b.received_at.getTime() - a.received_at.getTime());
  const hitung = (nilai: string[]) => [...new Set(nilai)].sort().map((n) => `  ${n}: ${nilai.filter((x) => x === n).length}`);
  // Nilai pilihan sudah disaring maskShape saat disimpan; yang lain tetap berbentuk «jenis:panjang».
  const enumBaris = ENUM_KEYS.flatMap((k) => {
    const nilai = urut.flatMap((b) => {
      const v = (b.shape as Record<string, unknown> | null)?.[k];
      return v === undefined ? [] : [JSON.stringify(v)];
    });
    return nilai.length ? [`${k}:`, ...hitung(nilai)] : [];
  });
  // Terbaru lebih dulu, jadi contoh pertama tiap kombinasi kunci adalah yang terbaru.
  const kombinasi = new Map<string, { n: number; outcome: Set<string>; contoh: unknown }>();
  for (const b of urut) {
    const kunci = [...new Set(jalur(b.shape))].sort().join(",");
    const k = kombinasi.get(kunci) ?? { n: 0, outcome: new Set<string>(), contoh: b.shape };
    k.n++;
    k.outcome.add(b.outcome);
    kombinasi.set(kunci, k);
  }
  return [
    `event: ${baris.length}; terakhir ${urut[0]!.received_at.toISOString()} (UTC)`,
    ...hitung(urut.map((b) => b.outcome)),
    ...enumBaris,
    "jalur JSON:",
    ...[...new Set(urut.flatMap((b) => jalur(b.shape)))].sort().map((j) => `  ${j}`),
    "contoh bentuk terbaru per kombinasi kunci:",
    ...[...kombinasi.values()].map((k) => `  [${k.n}x ${[...k.outcome].sort().join("+")}] ${JSON.stringify(k.contoh)}`),
  ];
}

async function main() {
  const { values } = parseArgs({ options: { hari: { type: "string", default: "7" } } });
  const hari = Number(values.hari);
  if (!Number.isInteger(hari) || hari < 1) throw new Error("--hari harus bilangan bulat minimal 1.");
  const r = await getPool().query<{ outcome: string; shape: unknown; received_at: Date }>(
    "select outcome, shape, received_at from woowa_inbound where received_at > now() - make_interval(days => $1)",
    [hari],
  );
  console.log(`woowa_inbound ${hari} hari terakhir`);
  console.log(ringkas(r.rows).join("\n"));
}

if (process.argv[1] && /woowa-bentuk\.[tj]s$/.test(process.argv[1])) {
  main()
    .catch((e) => {
      console.error(e instanceof Error ? e.message : "galat");
      process.exitCode = 1;
    })
    .finally(closePool);
}
