"use client";

import { useEffect } from "react";

/** Daftarkan service worker (hanya build produksi). Gagal mendaftar tidak mengganggu aplikasi. */
export function PwaRegister() {
  useEffect(() => {
    if (process.env.NODE_ENV === "production") navigator.serviceWorker?.register("/sw.js").catch(() => undefined);
  }, []);
  return null;
}
