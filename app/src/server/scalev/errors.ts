// Galat khusus alur Scalev. Pesan tidak boleh memuat nilai dari payload (PII) atau rahasia.
import { pgCode } from "../db/tx";

/** Payload cacat atau tidak konsisten: tidak dapat diperbaiki dengan mengulang. Event dikarantina. */
export class PayloadInvalidError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PayloadInvalidError";
  }
}

/** Data order belum lengkap dan detail dari API baca belum tersedia: ulangi nanti dengan backoff. */
export class DetailUnavailableError extends Error {
  constructor(message = "Detail order belum tersedia dari API baca.") {
    super(message);
    this.name = "DetailUnavailableError";
  }
}

/** Konektor ke penyedia nyata dikunci (CONNECTORS_ENABLED, mode live, rahasia). */
export class ConnectorDisabledError extends Error {
  constructor(message = "Konektor Scalev dinonaktifkan.") {
    super(message);
    this.name = "ConnectorDisabledError";
  }
}

const SCRUBS: [RegExp, string][] = [
  [/postgres(?:ql)?:\/\/\S+/gi, "<url-db>"],
  [/[\w.+-]+@[\w-]+\.[\w.-]+/g, "<email>"],
  [/bearer\s+\S+/gi, "bearer <disembunyikan>"],
  [/\+?\d[\d\s-]{7,}\d/g, "<angka>"],
  [/[A-Za-z0-9+/_-]{32,}={0,2}/g, "<token>"],
  [/:\s*"[^"]*"/g, ': "<disembunyikan>"'],
  [/\(([^()]*)\)=\(([^()]*)\)/g, "(<kolom>)=(<nilai>)"],
];

/** Buang PII dan rahasia dari teks bebas. */
export const scrub = (msg: string): string => SCRUBS.reduce((s, [re, to]) => s.replace(re, to), msg);

/** Pesan galat yang aman disimpan di last_error dan log: tanpa PII, rahasia, atau nilai payload. */
export function safeErrorMessage(e: unknown): string {
  const name = e instanceof Error ? e.name : "Error";
  const code = pgCode(e);
  const msg = scrub(e instanceof Error ? e.message : String(e));
  return `${name}${code ? ` [${code}]` : ""}: ${msg}`.slice(0, 300);
}
