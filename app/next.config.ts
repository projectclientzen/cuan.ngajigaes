import type { NextConfig } from "next";
import { baseSecurityHeaders } from "./src/server/security-headers";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // db/migrations dibaca saat runtime (status migrasi), jadi harus ikut keluaran standalone.
  outputFileTracingIncludes: { "/api/v1/health": ["./db/migrations/*.sql"] },
  // Header statis untuk semua rute. CSP (bernonce) dan HSTS bergantung permintaan/mode jadi dipasang di src/proxy.ts saat runtime.
  async headers() {
    return [{ source: "/:path*", headers: baseSecurityHeaders() }];
  },
  // Hanya dipasang oleh deploy/Dockerfile (NG_STANDALONE=1). Build biasa (`npm run build`, e2e, `next start`) tidak berubah.
  ...(process.env.NG_STANDALONE === "1" ? { output: "standalone" as const } : {}),
};

export default nextConfig;
