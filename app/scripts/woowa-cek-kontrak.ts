// Cocokkan contoh respons/payload WooWa (ditempel ke berkas lokal yang di-gitignore) dengan pengurai aplikasi. Tanpa jaringan.
//   npm run woowa:cek-kontrak [-- <direktori>]   (bawaan: fase0-mentah/woowa)
// Nama berkas menentukan jenis: send*.json, webhook*.json, status*.json, report*.json, check*.json.
// Yang dicetak hanya hasil pengenalan dan BENTUK payload (tanpa nomor, isi pesan atau kunci).
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isNotRegistered, maskShape, parseInbound, parseReport, parseSendResponse, parseStatusResponse } from "../src/server/woowa/parse";

const cek: Record<string, (v: unknown) => string | null> = {
  send: (v) => (parseSendResponse(v) ? "msg_id ditemukan" : null),
  webhook: (v) => {
    const m = parseInbound(v);
    if (m.ack) return "callback status pesan keluar (ack)";
    if (m.ignore) return "diabaikan (grup atau pesan keluar sendiri)";
    return m.phone && m.text !== null ? `pengirim dan teks ditemukan${m.msgId ? ", ID pesan ditemukan" : ", TANPA ID pesan"}` : null;
  },
  status: (v) => {
    const k = parseStatusResponse(v);
    return k ? `status ${k}` : null;
  },
  report: (v) => (parseReport(v).length ? `${parseReport(v).length} baris dikenali` : null),
  check: (v) => (isNotRegistered(v) ? "nomor TIDAK terdaftar" : "dianggap terdaftar atau tidak diketahui (periksa manual)"),
};

export function periksa(dir: string): { lines: string[]; gagal: number } {
  const lines: string[] = [];
  let gagal = 0;
  const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")).sort() : [];
  for (const f of files) {
    const jenis = Object.keys(cek).find((k) => f.startsWith(k));
    let v: unknown;
    try {
      v = JSON.parse(readFileSync(join(dir, f), "utf8"));
    } catch {
      v = undefined;
    }
    const hasil = jenis && v !== undefined ? cek[jenis]!(v) : null;
    if (!hasil) gagal++;
    lines.push(`${hasil ? "DIKENAL " : "TIDAK   "} ${f}: ${hasil ?? (!jenis ? "awalan nama tidak dikenal" : v === undefined ? "bukan JSON" : "bentuk tidak dikenal pengurai")}`);
    if (v !== undefined) lines.push(`         bentuk: ${JSON.stringify(maskShape(v))}`);
  }
  if (!files.length) lines.push(`Tidak ada berkas .json di ${dir}. Belum ada bukti.`);
  return { lines, gagal: gagal + (files.length ? 0 : 1) };
}

if (process.argv[1] && /woowa-cek-kontrak\.[tj]s$/.test(process.argv[1])) {
  const r = periksa(process.argv[2] ?? "fase0-mentah/woowa");
  console.log(r.lines.join("\n"));
  process.exit(r.gagal ? 1 : 0);
}
