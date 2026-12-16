import { createHmac, hkdfSync } from "node:crypto";
import { getEnv } from "./env";

/**
 * Pengenal berkunci untuk data yang tidak boleh disimpan mentah (login, alamat IP, user-agent) di auth_attempts,
 * auth_sessions dan audit_log. HMAC-SHA256 dengan kunci turunan SESSION_SECRET per tujuan, dipotong 32 heks.
 */
export function hmacId(purpose: string, value: string, secret = getEnv().sessionSecret): string {
  const key = Buffer.from(hkdfSync("sha256", secret, "ngajigaes", `id:${purpose}`, 32));
  return createHmac("sha256", key).update(value).digest("hex").slice(0, 32);
}

/** Alamat klien dari proksi tepercaya: entri terakhir X-Forwarded-For (ditambahkan proksi), lalu X-Real-IP. null bila tidak ada. */
export function clientIp(req: Request): string | null {
  const xff = req.headers.get("x-forwarded-for");
  if (xff) {
    const last = xff.split(",").at(-1)?.trim();
    if (last) return last.slice(0, 64);
  }
  return req.headers.get("x-real-ip")?.trim().slice(0, 64) || null;
}
