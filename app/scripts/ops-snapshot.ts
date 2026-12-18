// npm run ops:snapshot -- <berkas.json>            : simpan sidik jari data (pembayaran, opt-out, pesan terkirim) DB aktif
// npm run ops:verify -- <sebelum.json> [--halt]    : bandingkan DB aktif (hasil restore) dengan snapshot sebelum backup
//   --halt menutup pengiriman WooWa semua toko (woowa_sender.halted=true) sebelum verifikasi. Membuka kembali selalu manual.
// Exit 0 = identik dan aturan terpenuhi; exit 3 = ada selisih atau pelanggaran aturan.
import { readFileSync, writeFileSync } from "node:fs";
import { Client } from "pg";
import { assertSafeDatabaseUrl, databaseName, redactUrl, resolveDatabaseUrl } from "../src/server/db/url";
import { compareSnapshots, restoreRuleViolations, takeSnapshot } from "./lib/ops";

async function main() {
  const [mode, file] = [process.argv[2], process.argv[3]];
  const url = resolveDatabaseUrl();
  if (!url) throw new Error("DATABASE_URL belum diatur.");
  assertSafeDatabaseUrl(url);
  if (!mode || !file || !["snapshot", "verify"].includes(mode)) throw new Error("Pemakaian: ops-snapshot.ts snapshot <berkas> | verify <sebelum.json> [--halt]");
  const c = new Client({ connectionString: url, application_name: "ngajigaes-ops-snapshot" });
  await c.connect();
  try {
    if (mode === "snapshot") {
      const s = await takeSnapshot(c, databaseName(url));
      writeFileSync(file, JSON.stringify(s, null, 2) + "\n");
      console.log(`snapshot ${redactUrl(url)} -> ${file}`);
      for (const [code, st] of Object.entries(s.stores)) console.log(`  ${code}: order lunas ${st.payments.paidOrders}, omzet ${st.payments.paidRevenue}, opt-out ${st.optOut.revokedIdentities}, pesan keluar ${st.messages.sentCount}`);
      return;
    }
    if (process.argv.includes("--halt")) {
      const r = await c.query(
        `insert into woowa_sender (store_id, halted, halted_at, reason) select id, true, now(), 'pasca-restore: tutup sampai verifikasi selesai' from stores
         on conflict (store_id) do update set halted = true, halted_at = coalesce(woowa_sender.halted_at, now()), reason = coalesce(woowa_sender.reason, excluded.reason), updated_at = now()`,
      );
      console.log(`pengiriman ditutup untuk ${r.rowCount} toko`);
    }
    const before = JSON.parse(readFileSync(file, "utf8"));
    const after = await takeSnapshot(c, databaseName(url));
    const diffs = compareSnapshots(before, after);
    const rules = restoreRuleViolations(after);
    for (const d of diffs) console.log(`SELISIH  ${d.path}: sebelum ${JSON.stringify(d.before)} sesudah ${JSON.stringify(d.after)}`);
    for (const r of rules) console.log(`ATURAN   ${r}`);
    for (const [code, st] of Object.entries(after.stores)) {
      console.log(`  ${code}: pembayaran ${st.payments.paidOrders} order / Rp${st.payments.paidRevenue} | opt-out ${st.optOut.revokedIdentities} identitas, ${st.optOut.blockedDestinations} tujuan diblokir | pesan keluar ${st.messages.sentCount} | pengiriman ${st.invariants.senderHalted ? "TERTUTUP" : "TERBUKA"}`);
    }
    if (diffs.length === 0 && rules.length === 0) console.log("VERIFIKASI LULUS: pembayaran, opt-out dan pesan terkirim identik dengan sebelum backup. Pengiriman tetap tertutup sampai dibuka manual.");
    else {
      console.log("VERIFIKASI GAGAL: jangan membuka pengiriman.");
      process.exitCode = 3;
    }
  } finally {
    await c.end();
  }
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
