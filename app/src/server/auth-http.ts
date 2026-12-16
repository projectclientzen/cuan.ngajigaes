import { errorJson } from "./auth";

/**
 * Perlindungan CSRF untuk rute ubah-keadaan: cookie sesi SameSite=Lax, ditambah syarat JSON dan, bila ada,
 * header Origin harus sama dengan Host.
 */
export function checkMutation(req: Request): Response | null {
  if (!req.headers.get("content-type")?.includes("application/json")) {
    return errorJson(415, "UNSUPPORTED_MEDIA_TYPE", "Gunakan application/json.");
  }
  const origin = req.headers.get("origin");
  if (origin) {
    let host: string | null = null;
    try {
      host = new URL(origin).host;
    } catch {
      /* origin tidak valid */
    }
    const own = req.headers.get("host") ?? new URL(req.url).host;
    if (host !== own) return errorJson(403, "BAD_ORIGIN", "Asal permintaan tidak diizinkan.");
  }
  return null;
}
