// Verifikasi tanda tangan webhook Scalev pada ISI MENTAH (byte persis seperti diterima).
//
// STATUS: SKEMA MENUNGGU VALIDASI. Dokumentasi Scalev (verifikasi webhook, Audit-API [9-10]) belum
// diperiksa terhadap event nyata di sesi ini dan tidak boleh diakses dari lingkungan pengembangan.
// Asumsi kerja: HMAC-SHA256 isi mentah dengan rahasia penandatanganan webhook (terpisah dari API key),
// dikirim di header `X-Scalev-Hmac-Sha256` berkodekan base64. Jalur live menolak semua event sampai
// rahasia valid tersedia, dan skema ini dapat diganti lewat env tanpa mengubah kode:
//   NG_SCALEV_SIG_HEADER   nama header (bawaan x-scalev-hmac-sha256)
//   NG_SCALEV_SIG_ENCODING base64 | hex (bawaan base64)
//   NG_SCALEV_SIG_PREFIX   awalan nilai header, mis. "sha256=" (bawaan kosong)
import { createHmac, timingSafeEqual } from "node:crypto";

export interface SignatureScheme {
  header: string;
  algorithm: "sha256";
  encoding: "base64" | "hex";
  prefix: string;
}

export const DEFAULT_SIGNATURE_SCHEME: SignatureScheme = { header: "x-scalev-hmac-sha256", algorithm: "sha256", encoding: "base64", prefix: "" };

export function signatureScheme(env: Record<string, string | undefined> = process.env): SignatureScheme {
  const enc = env.NG_SCALEV_SIG_ENCODING?.trim().toLowerCase();
  if (enc && enc !== "base64" && enc !== "hex") throw new Error("NG_SCALEV_SIG_ENCODING harus base64 atau hex.");
  const header = env.NG_SCALEV_SIG_HEADER?.trim().toLowerCase();
  if (header && !/^[a-z0-9-]{1,64}$/.test(header)) throw new Error("NG_SCALEV_SIG_HEADER tidak valid.");
  return {
    header: header || DEFAULT_SIGNATURE_SCHEME.header,
    algorithm: "sha256",
    encoding: (enc as "base64" | "hex" | undefined) ?? DEFAULT_SIGNATURE_SCHEME.encoding,
    prefix: env.NG_SCALEV_SIG_PREFIX ?? DEFAULT_SIGNATURE_SCHEME.prefix,
  };
}

/** Nilai header tanda tangan untuk isi mentah (dipakai penerima dan alat replay sintetis). */
export function computeSignature(secret: string, rawBody: Uint8Array, scheme: SignatureScheme = DEFAULT_SIGNATURE_SCHEME): string {
  return scheme.prefix + createHmac(scheme.algorithm, secret).update(rawBody).digest(scheme.encoding);
}

/** Perbandingan waktu-konstan. Header kosong, awalan salah atau panjang berbeda = tidak valid. */
export function verifySignature(secret: string, rawBody: Uint8Array, headerValue: string | null | undefined, scheme: SignatureScheme = DEFAULT_SIGNATURE_SCHEME): boolean {
  if (!secret || !headerValue) return false;
  const expected = Buffer.from(computeSignature(secret, rawBody, scheme), "utf8");
  const got = Buffer.from(headerValue.trim(), "utf8");
  if (got.length !== expected.length) return false;
  return timingSafeEqual(got, expected);
}
