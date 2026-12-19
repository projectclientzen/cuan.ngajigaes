import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "NgajiGaes", template: "%s · NgajiGaes" },
  description: "Dashboard marketing internal NgajiGaes",
  robots: { index: false, follow: false },
  icons: { icon: "/ngajigaes.svg" },
};

// Semua halaman dirender per permintaan agar CSP bernonce dari proxy.ts berlaku juga di halaman 404.
export const dynamic = "force-dynamic";

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#066552" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="id">
      <body>{children}</body>
    </html>
  );
}
