// Galat sinkron Meta. Pesan yang disimpan (sync_runs.errors, ad_sync_windows.error_code, log) harus bebas token dan URL utuh.

export type MetaErrorCode =
  | "ACCESS_DENIED" // token dicabut/izin hilang/akun di luar cakupan
  | "RATE_LIMITED"
  | "PAGE_FAILED"
  | "TIMEOUT"
  | "CURSOR_LOOP"
  | "TOO_MANY_PAGES"
  | "ACCOUNT_MISMATCH"
  | "CURRENCY_MISMATCH"
  | "DUPLICATE_ROWS"
  | "INVALID_ROW"
  | "OUT_OF_RANGE"
  | "PARENT_CONFLICT"
  | "CONNECTOR_DISABLED"
  | "OVERLAP_RUNNING"
  | "UNEXPECTED";

export class MetaError extends Error {
  constructor(
    public readonly code: MetaErrorCode,
    message: string,
    public readonly retryAfterMs: number | null = null,
  ) {
    super(message);
    this.name = "MetaError";
  }
}

/** Akses dicabut atau akun di luar cakupan: hentikan percobaan berulang, tahan saran, minta validasi ulang. */
export class MetaAccessError extends MetaError {
  constructor(message = "Akses Meta ditolak atau dicabut.") {
    super("ACCESS_DENIED", message);
    this.name = "MetaAccessError";
  }
}

export class MetaRateLimitError extends MetaError {
  constructor(retryAfterMs: number | null = null) {
    super("RATE_LIMITED", "Batas laju Meta tercapai.", retryAfterMs);
    this.name = "MetaRateLimitError";
  }
}

export class ConnectorDisabledError extends MetaError {
  constructor(message = "Konektor Meta terkunci (CONNECTORS_ENABLED=false).") {
    super("CONNECTOR_DISABLED", message);
    this.name = "ConnectorDisabledError";
  }
}

const SECRETISH = [
  /access_token=[^&\s"']+/gi,
  /Bearer\s+[A-Za-z0-9._~+/=-]+/gi,
  /\bEA[A-Za-z0-9]{20,}\b/g, // bentuk token Meta
  /https?:\/\/[^\s"']+/gi, // URL utuh (bisa memuat token pada paginasi)
];

/** Pesan galat aman disimpan: tanpa token, tanpa URL utuh, dipotong. */
export function safeMetaError(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e);
  let out = raw;
  for (const re of SECRETISH) out = out.replace(re, "[disamarkan]");
  return out.slice(0, 300);
}

export const codeOf = (e: unknown): MetaErrorCode => (e instanceof MetaError ? e.code : "UNEXPECTED");
