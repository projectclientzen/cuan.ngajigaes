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

export function ringkas(baris: { outcome: string; shape: unknown; received_at: Date }[]): string[] {
  if (!baris.length) return ["Belum ada event."];
  const urut = [...baris].sort((a, b) => b.received_at.getTime() - a.received_at.getTime());
  const hasil = [...new Set(urut.map((b) => b.outcome))].sort();
  return [
    `event: ${baris.length}; terakhir ${urut[0]!.received_at.toISOString()} (UTC)`,
    ...hasil.map((o) => `  ${o}: ${urut.filter((b) => b.outcome === o).length}`),
    "jalur JSON:",
    ...[...new Set(urut.flatMap((b) => jalur(b.shape)))].sort().map((j) => `  ${j}`),
    "contoh bentuk terbaru per outcome:",
    ...hasil.map((o) => `  ${o}: ${JSON.stringify(urut.find((b) => b.outcome === o)!.shape)}`),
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
