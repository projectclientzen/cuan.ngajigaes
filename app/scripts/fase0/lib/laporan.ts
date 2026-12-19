// Model dan pencetak laporan selisih kontrak. Tidak pernah mencetak nilai payload, hanya nama bidang dan jenis selisih.
export type Tingkat = "gagal" | "peringatan" | "info";

export interface Temuan {
  tingkat: Tingkat;
  kode: string;
  berkas: string;
  pesan: string;
}

export type StatusKriteria = "lulus" | "gagal" | "belum_terbukti";

export interface Kriteria {
  id: string;
  uji: string;
  nama: string;
  status: StatusKriteria;
  dasar: string;
}

export interface Laporan {
  sumber: string;
  jumlahBerkas: number;
  sintetis: boolean;
  temuan: Temuan[];
  kriteria: Kriteria[];
  catatan: string[];
}

export class Pencatat {
  readonly temuan: Temuan[] = [];
  add(tingkat: Tingkat, kode: string, berkas: string, pesan: string): void {
    // satu temuan per (kode, berkas, pesan)
    if (!this.temuan.some((t) => t.kode === kode && t.berkas === berkas && t.pesan === pesan)) this.temuan.push({ tingkat, kode, berkas, pesan });
  }
  gagal(kode: string, berkas: string, pesan: string): void { this.add("gagal", kode, berkas, pesan); }
  peringatan(kode: string, berkas: string, pesan: string): void { this.add("peringatan", kode, berkas, pesan); }
  info(kode: string, berkas: string, pesan: string): void { this.add("info", kode, berkas, pesan); }
  adaGagal(kodeAwalan?: string): boolean {
    return this.temuan.some((t) => t.tingkat === "gagal" && (!kodeAwalan || t.kode.startsWith(kodeAwalan)));
  }
}

const LABEL: Record<Tingkat, string> = { gagal: "GAGAL", peringatan: "PERIKSA", info: "INFO" };
const LABEL_K: Record<StatusKriteria, string> = { lulus: "LULUS", gagal: "GAGAL", belum_terbukti: "BELUM TERBUKTI" };

/** Kode keluar: 0 tidak ada selisih, 1 ada selisih kontrak (atau kriteria belum terbukti bila ketat). */
export function kodeKeluar(l: Laporan, ketat: boolean): number {
  if (l.temuan.some((t) => t.tingkat === "gagal") || l.kriteria.some((k) => k.status === "gagal")) return 1;
  if (ketat && l.kriteria.some((k) => k.status === "belum_terbukti")) return 1;
  return 0;
}

export function vonis(l: Laporan, ketat: boolean): string {
  if (l.temuan.some((t) => t.tingkat === "gagal") || l.kriteria.some((k) => k.status === "gagal")) return "ADA SELISIH KONTRAK. Adaptor atau pemetaan perlu diubah sebelum Fase 0 dinyatakan lulus.";
  const belum = l.kriteria.filter((k) => k.status === "belum_terbukti");
  if (l.sintetis) return "LATIHAN: sampel bertanda sintetis. Hasil ini membuktikan alatnya jalan, BUKAN bahwa Fase 0 lulus.";
  if (belum.length) return ketat ? "BELUM LULUS: ada kriteria yang belum terbukti dari sampel." : "Tidak ada selisih pada sampel, tetapi ada kriteria yang belum terbukti (lihat daftar). Fase 0 belum lulus penuh.";
  return "Sampel cocok dengan kontrak adaptor dan semua kriteria terbukti dari sampel.";
}

export function teks(l: Laporan, ketat = false): string {
  const out: string[] = [];
  out.push(`Laporan selisih kontrak Fase 0: ${l.sumber}`);
  out.push(`Berkas dibaca: ${l.jumlahBerkas}${l.sintetis ? " (ADA sampel sintetis)" : ""}`);
  out.push("");
  for (const t of ["gagal", "peringatan", "info"] as Tingkat[]) {
    const ds = l.temuan.filter((x) => x.tingkat === t);
    if (!ds.length) continue;
    out.push(`${LABEL[t]} (${ds.length})`);
    for (const d of ds) out.push(`  [${d.kode}] ${d.berkas}: ${d.pesan}`);
    out.push("");
  }
  if (!l.temuan.length) out.push("Tidak ada temuan.\n");
  out.push("Kriteria lulus");
  for (const k of l.kriteria) out.push(`  ${LABEL_K[k.status].padEnd(14)} ${k.uji.padEnd(8)} ${k.nama}: ${k.dasar}`);
  if (l.catatan.length) {
    out.push("");
    out.push("Catatan");
    for (const c of l.catatan) out.push(`  - ${c}`);
  }
  out.push("");
  out.push(`Vonis: ${vonis(l, ketat)}`);
  return out.join("\n");
}
