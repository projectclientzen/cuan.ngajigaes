// Header keamanan respons (KEAMANAN M2). Fungsi murni tanpa I/O supaya bisa diuji dan dipakai next.config.ts dan proxy.ts.
// CSP halaman memakai nonce per permintaan (dibuat di proxy.ts); Next menempelkan nonce itu ke skrip bawaannya.
// style-src tetap 'unsafe-inline' karena komponen memakai atribut style (grafik, lebar bar). Risikonya rendah dibanding skrip
// dan dicatat sebagai sisa risiko di eksekusi/KEAMANAN.md. Font berasal dari /fonts (same-origin), tanpa CDN.

export interface CspOptions {
  nonce: string;
  /** `next dev` butuh eval untuk React refresh; produksi tidak. */
  dev?: boolean;
  /** Paksa permintaan http ke https (hanya di belakang TLS: live/produksi). */
  upgradeInsecure?: boolean;
}

/** Satu-satunya asal gambar luar: CDN gambar produk Scalev. Host persis, tanpa wildcard. */
export const IMAGE_HOSTS = ["https://cdn.scalev.id", "https://cdn.scalev.com"];

export function buildCsp({ nonce, dev = false, upgradeInsecure = false }: CspOptions): string {
  const script = ["'self'", `'nonce-${nonce}'`, "'strict-dynamic'", ...(dev ? ["'unsafe-eval'"] : [])];
  const directives = [
    "default-src 'self'",
    `script-src ${script.join(" ")}`,
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob: ${IMAGE_HOSTS.join(" ")}`,
    "font-src 'self'",
    "connect-src 'self'",
    "manifest-src 'self'",
    "media-src 'none'",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ];
  if (upgradeInsecure) directives.push("upgrade-insecure-requests");
  return directives.join("; ");
}

/** CSP untuk respons API (JSON/CSV/SSE): tidak ada yang boleh dimuat atau dibingkai. */
export const API_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

export const PERMISSIONS_POLICY = [
  "accelerometer=()",
  "autoplay=()",
  "camera=()",
  "display-capture=()",
  "geolocation=()",
  "gyroscope=()",
  "magnetometer=()",
  "microphone=()",
  "payment=()",
  "usb=()",
  "interest-cohort=()",
].join(", ");

export interface HeaderKV {
  key: string;
  value: string;
}

/** Header yang sama untuk semua rute (halaman dan API). */
export function baseSecurityHeaders(opts: { hsts?: boolean } = {}): HeaderKV[] {
  const h: HeaderKV[] = [
    { key: "X-Frame-Options", value: "DENY" },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    { key: "Permissions-Policy", value: PERMISSIONS_POLICY },
    { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
    { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
    { key: "X-DNS-Prefetch-Control", value: "off" },
  ];
  if (opts.hsts) h.push({ key: "Strict-Transport-Security", value: "max-age=31536000" });
  return h;
}

/** HSTS hanya bila aplikasi benar-benar dilayani lewat TLS: mode live. Staging memakai TLS di proksi. */
export function hstsEnabled(env: Record<string, string | undefined>): boolean {
  return env.APP_MODE === "live";
}

/** Nonce acak 128 bit (base64) untuk satu permintaan. */
export function makeNonce(): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  let s = "";
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s);
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export interface CrossOriginInput {
  method: string;
  /** Path permintaan, mis. /api/v1/orders. */
  pathname: string;
  origin: string | null;
  host: string | null;
  forwardedHost: string | null;
  secFetchSite: string | null;
}

/**
 * CSRF untuk rute API yang mengubah keadaan: cookie sesi sudah SameSite=Lax; di atasnya, Origin (bila ada) harus sama dengan
 * host yang dilayani, dan permintaan yang ditandai browser sebagai lintas-situs ditolak walau tanpa Origin. Webhook server ke
 * server (/api/webhooks/) dikecualikan: tidak membawa cookie dan diamankan tanda tangan. Mengembalikan alasan penolakan atau null.
 */
export function crossOriginReason(i: CrossOriginInput): string | null {
  if (!i.pathname.startsWith("/api/") || i.pathname.startsWith("/api/webhooks/")) return null;
  if (SAFE_METHODS.has(i.method.toUpperCase())) return null;
  if (i.origin !== null) {
    let originHost: string | null = null;
    try {
      originHost = new URL(i.origin).host;
    } catch {
      return "Origin tidak valid";
    }
    const own = [i.host, i.forwardedHost?.split(",")[0]?.trim() ?? null].filter((x): x is string => !!x);
    if (!own.includes(originHost)) return "Origin berbeda dari host";
    return null;
  }
  const site = i.secFetchSite?.toLowerCase() ?? null;
  if (site === "cross-site" || site === "same-site") return "Permintaan lintas situs";
  return null;
}
