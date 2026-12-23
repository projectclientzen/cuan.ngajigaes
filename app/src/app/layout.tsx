import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { liveToday } from "@/domain/metrics";
import { PwaRegister } from "@/components/PwaRegister";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "NgajiGaes", template: "%s · NgajiGaes" },
  description: "Dashboard marketing internal NgajiGaes",
  robots: { index: false, follow: false },
  icons: { icon: "/ngajigaes.svg", apple: "/icons/apple-touch-icon.png" },
  appleWebApp: { title: "NgajiGaes" },
};

// Semua halaman dirender per permintaan agar CSP bernonce dari proxy.ts berlaku juga di halaman 404.
export const dynamic = "force-dynamic";

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#066552" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="id" data-live-today={liveToday() ?? undefined}>
      <body>
        {children}
        <PwaRegister />
      </body>
    </html>
  );
}
