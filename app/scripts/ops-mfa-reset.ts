// npm run ops:mfa-reset -- --email <login>
// Darurat: HP authenticator hilang dan kode pemulihan habis. Hanya dari shell server, butuh terminal dan ketik ulang login.
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { closePool, getPool } from "../src/server/db/pool";
import { withTx } from "../src/server/db/tx";
import { lingkungan } from "./aktivasi/jalankan";
import { emergencyMfaReset } from "./lib/mfa-reset";

async function main() {
  const { values } = parseArgs({ options: { email: { type: "string" } } });
  lingkungan(); // menolak APP_MODE=demo (tanpa MFA) dan database yang tidak aman
  const login = values.email?.trim().toLowerCase();
  if (!login) throw new Error("Sertakan --email <login pengguna>.");
  if (!process.stdin.isTTY) throw new Error("Jalankan langsung di terminal server; konfirmasi tidak boleh lewat pipa atau berkas.");
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const typed = await rl.question(`Hapus MFA dan cabut semua sesi ${login}. Ketik ulang login untuk melanjutkan: `);
  rl.close();
  if (typed.trim().toLowerCase() !== login) throw new Error("Konfirmasi tidak sama. Tidak ada yang diubah.");
  getPool();
  const r = await withTx((tx) => emergencyMfaReset(tx, login));
  console.log(`Selesai. MFA ${r.enrolled ? "dihapus" : "memang belum terdaftar"}; ${r.sessions} sesi dicabut. Segera masuk dan daftarkan authenticator baru.`);
}

main()
  .then(() => closePool())
  .catch(async (e) => {
    console.error(e instanceof Error ? e.message : "Gagal. Tidak ada yang diubah.");
    await closePool().catch(() => undefined);
    process.exit(1);
  });
