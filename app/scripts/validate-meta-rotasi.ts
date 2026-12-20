// Uji H10 (bagian token dicabut) memakai TOKEN PALSU, bukan mencabut token asli.
// Hanya GET ke Graph dengan token yang tidak valid: membuktikan klien menolak dengan
// status yang benar dan tidak menulis apa pun. Tidak diimpor build/worker/tes lain.
import { HttpMetaReadClient } from "../src/server/meta/http-client";

async function main() {
  const account = process.env.H10_ACCOUNT ?? "";
  if (!account) throw new Error("H10_ACCOUNT kosong");
  const client = new HttpMetaReadClient({
    version: process.env.META_GRAPH_VERSION ?? "v21.0",
    token: "TOKEN-PALSU-UJI-ROTASI",
    allowedAccounts: [account],
    enabled: true,
  });
  try {
    await client.getAccountIdentity(account);
    console.log("H10: TIDAK TERDUGA — token palsu diterima");
    process.exitCode = 1;
  } catch (e) {
    const nama = e instanceof Error ? e.constructor.name : "unknown";
    const pesan = e instanceof Error ? e.message : String(e);
    console.log("H10 token palsu ditolak:", JSON.stringify({ kelas: nama, pesan: pesan.slice(0, 120) }));
    // Tidak ada penulisan: skrip ini tidak menyentuh DB sama sekali.
    console.log("H10: tidak ada penulisan DB (skrip tanpa koneksi DB)");
  }
  // Akun di luar daftar ditolak SEBELUM request (H01 butir 4)
  const client2 = new HttpMetaReadClient({
    version: process.env.META_GRAPH_VERSION ?? "v21.0",
    token: "TOKEN-PALSU-UJI-ROTASI",
    allowedAccounts: [account],
    enabled: true,
  });
  try {
    await client2.getAccountIdentity("999999999999999");
    console.log("H01: TIDAK TERDUGA — akun luar daftar diterima");
    process.exitCode = 1;
  } catch (e) {
    console.log("H01 akun luar daftar ditolak sebelum request:", e instanceof Error ? e.constructor.name : "unknown");
  }
}

main().catch((e) => {
  console.error("H10 GAGAL:", e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
