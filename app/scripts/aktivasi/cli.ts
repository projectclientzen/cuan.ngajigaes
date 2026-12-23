// npm run aktivasi:cek -- --berkas <jalur>
// npm run aktivasi:impor -- --berkas <jalur> [--terapkan]
// npm run aktivasi:atur-sandi -- --login <login> [--sementara [--reset-mfa]]
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { parseArgs } from "node:util";
import { closePool, getPool } from "../../src/server/db/pool";
import { withTx } from "../../src/server/db/tx";
import { aturSandi, Ditolak, impor, lingkungan, sandiSementara } from "./jalankan";
import { periksaBerkas } from "./skema";

/** npm menjalankan skrip dari app/; jalur relatif dibaca dari folder tempat perintah diketik. */
const baca = (jalur: string | undefined): string => {
  if (!jalur) throw new Ditolak("Sertakan --berkas <jalur>.");
  try {
    return readFileSync(resolve(process.env.INIT_CWD ?? process.cwd(), jalur), "utf8");
  } catch {
    throw new Ditolak(`Berkas tidak bisa dibaca: ${jalur}`);
  }
};

function tanyaTersembunyi(tanya: string): Promise<string> {
  let bisu = false;
  const out = new Writable({ write: (c, _e, cb) => { if (!bisu) process.stdout.write(c); cb(); } });
  const rl = createInterface({ input: process.stdin, output: out, terminal: true });
  return new Promise((ok) => {
    rl.question(tanya, (j) => { rl.close(); process.stdout.write("\n"); ok(j); });
    bisu = true;
  });
}

async function main() {
  const [perintah, ...sisa] = process.argv.slice(2);
  const { values } = parseArgs({ args: sisa, options: { berkas: { type: "string" }, login: { type: "string" }, terapkan: { type: "boolean", default: false }, sementara: { type: "boolean", default: false }, "reset-mfa": { type: "boolean", default: false } } });

  if (perintah === "cek") {
    const p = periksaBerkas(baca(values.berkas));
    if (p.kosong.length) console.log(`Butir masih kosong (${p.kosong.length}):\n${p.kosong.map((x) => `  - ${x}`).join("\n")}`);
    if (p.galat.length) console.log(`Isian salah (${p.galat.length}):\n${p.galat.map((x) => `  - ${x}`).join("\n")}`);
    if (p.data) console.log(`Lengkap dan sah.${p.data.contoh ? " Berkas masih bertanda contoh: true." : ""}`);
    else process.exitCode = 1;
    if (p.kosong.length && !p.galat.length) console.log("Pemeriksaan antar butir berjalan setelah semua terisi.");
    return;
  }
  if (perintah === "impor") {
    const h = await impor(baca(values.berkas), { terapkan: values.terapkan });
    console.log(`${values.terapkan ? "DITERAPKAN" : "DRY-RUN (tidak ada yang ditulis)"} · APP_MODE=${h.mode} · ${h.database}`);
    for (const c of h.perubahan) console.log(`  ${c.butir.padEnd(8)} ${c.teks}`);
    console.log(`Total: ${h.perubahan.length} perubahan${values.terapkan ? " tersimpan dalam satu transaksi" : ""}.`);
    for (const c of h.catatan) console.log(`Catatan: ${c}`);
    if (!values.terapkan && h.perubahan.length) console.log("Sudah benar? Ulangi dengan --terapkan.");
    return;
  }
  if (perintah === "atur-sandi") {
    lingkungan();
    if (!values.login) throw new Ditolak("Sertakan --login <login>.");
    if (values["reset-mfa"] && !values.sementara) throw new Ditolak("--reset-mfa hanya bersama --sementara.");
    if (values.sementara) {
      // Sengaja boleh tanpa TTY: dijalankan agen operasi, sandinya dipakai sekali lalu wajib diganti pemiliknya.
      getPool();
      const r = await withTx((tx) => sandiSementara(tx, values.login!, new Date(), { resetMfa: values["reset-mfa"] }));
      const wib = (d: Date) => d.toLocaleString("id-ID", { timeZone: "Asia/Jakarta", dateStyle: "long", timeStyle: "short" });
      const sampai = wib(r.berlakuSampai);
      console.log(`Sandi sementara untuk ${values.login} (sekali masuk, berlaku sampai ${sampai} WIB):\n\n  ${r.sandi}\n`);
      console.log("Hanya ditampilkan sekali. Kirim ke pemiliknya satu kali, jangan disimpan. Sesi lama sudah dicabut.");
      console.log(
        r.mfaSejak
          ? `MFA terdaftar sejak ${wib(r.mfaSejak)} WIB; kode authenticator diminta saat masuk. Bila bukan pemilik yang mendaftarkannya atau HP-nya hilang, jalankan lagi dengan --reset-mfa.`
          : "Belum ada authenticator (MFA) di akun ini. Pemilik wajib mendaftarkannya sesudah ganti sandi; sebelum itu dashboard tertutup.",
      );
      return;
    }
    if (!process.stdin.isTTY) throw new Ditolak("Jalankan langsung di terminal server; sandi tidak boleh dikirim lewat pipa atau berkas.");
    const a = await tanyaTersembunyi(`Sandi baru untuk ${values.login}: `);
    if (a !== (await tanyaTersembunyi("Ulangi sandi: "))) throw new Ditolak("Sandi tidak sama.");
    getPool();
    await withTx((tx) => aturSandi(tx, values.login!, a));
    console.log("Sandi tersimpan. Pemilik dan keuangan diminta mendaftarkan authenticator (MFA) saat masuk pertama.");
    return;
  }
  throw new Ditolak("Perintah: cek | impor | atur-sandi");
}

main()
  .then(() => closePool())
  .catch(async (e) => {
    console.error(e instanceof Ditolak ? e.message : `GAGAL, tidak ada yang disimpan. ${e instanceof Error ? e.message : ""}`);
    await closePool().catch(() => undefined);
    process.exit(1);
  });
