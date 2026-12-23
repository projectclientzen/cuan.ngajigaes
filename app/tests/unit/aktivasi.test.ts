import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { konfigurasiAlarm, peranDiToko, periksaBerkas, retensiDari, semuaPeran, SEMUA_BUTIR, urutkanPeran } from "../../scripts/aktivasi/skema";
import { PROPOSED_RETENTION } from "../../src/domain/retention";

const berkas = (n: string) => readFileSync(resolve(__dirname, "../../../eksekusi/keputusan", n), "utf8");
const contoh = berkas("keputusan.contoh.yaml");
const ubah = (dari: string, ke: string): string => {
  expect(contoh).toContain(dari);
  return contoh.replace(dari, ke);
};
const galat = (s: string) => periksaBerkas(s).galat.join("\n");

describe("berkas keputusan B1–B5", () => {
  it("contoh sintetis lengkap, sah dan bertanda contoh; tanpa data pribadi", () => {
    const p = periksaBerkas(contoh);
    expect(p).toMatchObject({ kosong: [], galat: [] });
    expect(p.data?.contoh).toBe(true);
    expect(contoh).not.toMatch(/@|password|sandi:/);
    // Setiap butir formulir B1.x–B5.x punya tempat.
    const formulir = [...berkas("../KEPUTUSAN-B1-B5.md").matchAll(/^\| (B[1-5]\.\d) \|/gm)].map((m) => m[1]);
    expect([...SEMUA_BUTIR].sort()).toEqual(formulir.sort());
  });

  it("templat kosong melaporkan semua butir wajib, bukan galat lain", () => {
    const p = periksaBerkas(berkas("keputusan.kosong.yaml"));
    expect(p.galat).toEqual([]);
    expect(p.kosong).toEqual(["bulan_target", "pemilik_utama", "hpp_berlaku_sejak", ...SEMUA_BUTIR]);
    expect(p.data).toBeNull();
  });

  it("nilai kosong di dalam butir disebut sampai barisnya", () => {
    expect(periksaBerkas(ubah("B1.2: { toko-contoh: 50000000 }", "B1.2: { toko-contoh: }")).kosong).toEqual(["B1.2 → toko-contoh"]);
  });

  it.each([
    ["B3.3: HPP 0 tanpa konfirmasi", 'EBOOK-CONTOH: "0, dikonfirmasi"', "EBOOK-CONTOH: 0", /B3\.3 → EBOOK-CONTOH: .*0, dikonfirmasi/],
    ["B2.5 menolak MFA", "B2.5: setuju", "B2.5: tidak", /B2\.5: MFA wajib/],
    ["B4 di bawah batas", "B4.6: 730", "B4.6: 30", /B4\.6: /],
    ["dana tes melebihi pagu", "B1.5: { toko-contoh: 1500000 }", "B1.5: { toko-contoh: 20000000 }", /B1\.5: .*melebihi/],
    ["toko tak dikenal", "B1.4: { toko-contoh: 10000000 }", "B1.4: { toko-lain: 10000000 }", /B1\.4: .*toko-lain/],
    ["empat mata", "peran: [keuangan]", "peran: [marketing]", /empat mata/],
    ["cadangan sama dengan pemilik", "B2.3: keuangan-contoh", "B2.3: pemilik-contoh", /B2\.3:/],
    ["token mentah sebagai ref", 'token_ref: "env:ALERT_BOT_TOKEN"', 'token_ref: "abc"', /B5\.1 → token_ref/],
    ["kunci salah ketik", "B5.7: 26", "B5.7: 26\nB5.8: 1", /B5\.8: kunci tidak dikenal/],
  ])("%s", (_n, dari, ke, pola) => {
    expect(galat(ubah(dari, ke))).toMatch(pola);
  });

  it("data pribadi dan rahasia ditolak tanpa diulang di pesan", () => {
    for (const [dari, ke] of [
      ["B3.6: Rekening usaha, mingguan (contoh)", "B3.6: hubungi 0812-3456-7890"],
      ["B3.6: Rekening usaha, mingguan (contoh)", "B3.6: kirim ke orang@contoh.id"],
      ['token_ref: "env:ALERT_BOT_TOKEN"', 'token_ref: "123456789:AAHxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"'],
      ["inisial: KC,", "inisial: KC, password: rahasia-sekali,"],
    ] as const) {
      const g = galat(ubah(dari, ke));
      expect(g).toMatch(/data pribadi atau rahasia|tidak boleh ada|nomor HP|token/);
      expect(g).not.toMatch(/3456-7890|orang@|AAHxxx|rahasia-sekali/);
    }
  });

  it("YAML rusak: hanya posisi, isi baris tidak dikutip", () => {
    const g = galat("B1.1: [\n  token: sangat-rahasia");
    expect(g).toMatch(/baris \d+/);
    expect(g).not.toContain("sangat-rahasia");
  });

  it("usulan, kanal perekam dan urutan peran", () => {
    const k = periksaBerkas(ubah("B4.1: 30", "B4.1: usulan").replace(/^B5\.1: .*$/m, "B5.1: { kanal: perekam }")).data!;
    expect(retensiDari(k).webhook_payload).toBe(PROPOSED_RETENTION.webhook_payload);
    expect(konfigurasiAlarm(k)).toMatchObject({ channel: "recorder", recipient_ref: null, token_ref: null });
    expect(urutkanPeran(["marketing", "pemilik"])).toEqual(["pemilik", "marketing"]);
  });

  it("peran_toko mengganti peran di satu toko; akun memegang gabungannya", () => {
    const k = periksaBerkas(ubah("peran: [keuangan], toko: [toko-contoh]", "peran: [keuangan], toko: [toko-contoh], peran_toko: { toko-contoh: [cs, keuangan] }")).data!;
    const o = k["B2.1"][1]!;
    expect(peranDiToko(o, "toko-contoh")).toEqual(["cs", "keuangan"]);
    expect(semuaPeran(o)).toEqual(["cs", "keuangan"]);
    expect(galat(ubah("peran: [cs], toko: [toko-contoh]", "peran: [cs], toko: [toko-contoh], peran_toko: { toko-lain: [cs] }"))).toMatch(/peran_toko "toko-lain"/);
  });

  it("satu pemilik: login email, tanpa cadangan dan tanpa orang kedua (keputusan 23 Des)", () => {
    const satu = berkas("keputusan.satu-owner.contoh.yaml");
    const p = periksaBerkas(satu);
    expect(p).toMatchObject({ kosong: [], galat: [] });
    expect(p.data?.contoh).toBe(true);
    expect(p.data?.["B2.1"]).toHaveLength(1);
    // Alamat contoh berdomain cadangan: lupa mengganti = ditolak di live.
    expect(p.data?.pemilik_utama).toMatch(/\.example$/);
    // Email hanya sah di kolom login.
    expect(galat(satu.replace("B3.6: ", "B3.6: orang@contoh.id "))).toMatch(/B3\.6: berisi alamat email/);
    expect(galat(satu.replace("nama: Pemilik (contoh)", "nama: orang@contoh.id"))).toMatch(/nama: berisi alamat email/);
  });

  it("id_scalev harus berpola ID toko Scalev (angka atau store_xxx)", () => {
    const isi = (v: string) => ubah("{ kode: toko-contoh, nama: Toko Contoh }", `{ kode: toko-contoh, nama: Toko Contoh, id_scalev: ${v} }`);
    for (const v of ['"1234567"', '"store_AbC123"']) expect(periksaBerkas(isi(v)).galat, v).toEqual([]);
    for (const v of ['"sim-store-demo"', '"0123"', '"store_"']) expect(galat(isi(v)), v).toMatch(/ID toko Scalev asli/);
    expect(galat(isi("1234567"))).toMatch(/tanda kutip/);
  });

  it("lebih dari satu pengguna tetap wajib empat mata dan cadangan", () => {
    const dua = ubah("peran: [keuangan]", "peran: [marketing]").replace("B2.3: keuangan-contoh", "B2.3: tidak_ada");
    expect(galat(dua)).toMatch(/empat mata/);
    expect(galat(dua)).toMatch(/B2\.3:/);
  });
});
