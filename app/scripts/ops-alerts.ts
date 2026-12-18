// npm run ops:alerts — satu putaran alarm (sama dengan job worker `ops.alerts`) dari luar worker. Jadwalkan tiap 5 menit dari
// cron/systemd timer di VPS: inilah yang tetap berjalan ketika worker mati (worker tidak bisa melaporkan matinya sendiri).
//   OPS_ALERTS_DRY=1  hanya tampilkan rencana, tanpa kirim dan tanpa menulis
// Kanal: lihat src/server/alerts/notifier.ts. Demo/test selalu perekam; kanal luar terkunci sampai keputusan pemilik (B5).
import { closePool, getPool } from "../src/server/db/pool";
import { runPgAlertCycle } from "../src/server/alerts/service";

async function main() {
  const res = await runPgAlertCycle(getPool(), { dryRun: process.env.OPS_ALERTS_DRY === "1" });
  if (res === null) console.log("ops:alerts dilewati: putaran lain sedang berjalan.");
  else {
    console.log(`ops:alerts ${process.env.OPS_ALERTS_DRY === "1" ? "(dry-run) " : ""}aktif ${res.firing}, aksi ${res.actions.length}`);
    for (const a of res.actions) console.log(`  ${a.kind.padEnd(7)} ${a.severity.padEnd(8)} ${a.key} -> ${a.delivery}`);
  }
}
main().then(() => closePool()).catch(async (e) => {
  console.error(e instanceof Error ? e.message : e);
  await closePool().catch(() => undefined);
  process.exit(1);
});
