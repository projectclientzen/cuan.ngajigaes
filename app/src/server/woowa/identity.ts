// Kunci tujuan (HMAC) dan enkripsi nilai identitas nomor (ERD 9). Nomor mentah tidak pernah disimpan atau dicatat;
// tabel menyimpan hash berkunci untuk pencarian dan nilai terenkripsi untuk pengiriman.
// Kunci: IDENTITY_KEY (minimal 32 karakter). Live wajib mengisinya; demo/test memakai kunci pengembangan tetap agar
// proses web, worker dan skrip seed sepakat tanpa konfigurasi.
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from "node:crypto";
import { getEnv, weakSecretReason } from "@/server/env";

const DEV_KEY = "ngajigaes-dev-identity-key-hanya-untuk-simulasi";

function rootKey(): string {
  const v = process.env.IDENTITY_KEY?.trim();
  if (v) {
    if (v.length < 32) throw new Error("IDENTITY_KEY minimal 32 karakter.");
    if (getEnv().mode === "live") {
      const weak = weakSecretReason(v);
      if (weak) throw new Error(`IDENTITY_KEY terlalu lemah untuk mode live: ${weak}.`);
    }
    return v;
  }
  if (getEnv().mode === "live") throw new Error("Mode live butuh IDENTITY_KEY untuk nomor tujuan.");
  return DEV_KEY;
}

const derive = (purpose: string): Buffer => Buffer.from(hkdfSync("sha256", rootKey(), "ngajigaes", `identity:${purpose}`, 32));

/** Kunci tujuan untuk satu nomor E.164: sama untuk semua format asal. */
export const phoneDestKey = (e164: string): string => createHmac("sha256", derive("hmac")).update(e164).digest("hex");

export function encryptValue(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", derive("enc"), iv);
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return `v1:${Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64")}`;
}

/** null bila format bukan v1 (mis. nilai penanda seed) atau gagal verifikasi. */
export function decryptValue(enc: string): string | null {
  if (!enc.startsWith("v1:")) return null;
  try {
    const buf = Buffer.from(enc.slice(3), "base64");
    const d = createDecipheriv("aes-256-gcm", derive("enc"), buf.subarray(0, 12));
    d.setAuthTag(buf.subarray(12, 28));
    return Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString("utf8");
  } catch {
    return null;
  }
}
