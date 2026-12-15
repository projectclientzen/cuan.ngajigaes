import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "NgajiGaes", template: "%s · NgajiGaes" },
  description: "Dashboard marketing internal NgajiGaes",
  robots: { index: false, follow: false },
  icons: { icon: "/ngajigaes.svg" },
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#066552" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="id">
      <body>{children}</body>
    </html>
  );
}
