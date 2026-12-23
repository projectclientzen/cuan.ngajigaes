import type { MetadataRoute } from "next";

/** PWA: dipasang di HP pemilik. Disajikan di /manifest.webmanifest. */
export default function manifest(): MetadataRoute.Manifest {
  const icon = (file: string, size: number, purpose: "any" | "maskable") => ({ src: `/icons/${file}.png`, sizes: `${size}x${size}`, type: "image/png", purpose });
  return {
    name: "NgajiGaes",
    short_name: "NgajiGaes",
    description: "Dashboard marketing internal NgajiGaes",
    lang: "id",
    start_url: "/ringkasan",
    scope: "/",
    display: "standalone",
    theme_color: "#066552",
    background_color: "#ffffff",
    icons: [icon("icon-192", 192, "any"), icon("icon-512", 512, "any"), icon("maskable-512", 512, "maskable")],
  };
}
