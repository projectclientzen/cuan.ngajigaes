import type { NextConfig } from "next";
import { baseSecurityHeaders } from "./src/server/security-headers";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // Header statis untuk semua rute. CSP (bernonce) dan HSTS bergantung permintaan/mode jadi dipasang di src/proxy.ts saat runtime.
  async headers() {
    return [{ source: "/:path*", headers: baseSecurityHeaders() }];
  },
};

export default nextConfig;
