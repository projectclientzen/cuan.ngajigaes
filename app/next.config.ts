import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // Hanya dipasang oleh deploy/Dockerfile (NG_STANDALONE=1). Build biasa (`npm run build`, e2e, `next start`) tidak berubah.
  ...(process.env.NG_STANDALONE === "1" ? { output: "standalone" as const } : {}),
};

export default nextConfig;
