"use client";

import { Download } from "lucide-react";
import { useState } from "react";
import { Button, useToast } from "@/components/ui";
import { toRequestError } from "@/features/api";

/** Ekspor CSV produk atau eksperimen lewat rutenya sendiri; cakupan dan penyamaran sama dengan daftar di layar. */
export function ProdukExportButton({ path, filters, disabled }: { path: "/api/v1/products/export" | "/api/v1/experiments/export"; filters: Record<string, string>; disabled?: boolean }) {
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  async function run() {
    setBusy(true);
    try {
      const res = await fetch(path, { method: "POST", credentials: "same-origin", cache: "no-store", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ filters }) });
      if (!res.ok) throw await toRequestError(res);
      const name = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") ?? "")?.[1] ?? "NgajiGaes-produk.csv";
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      toast.show("Ekspor selesai. Berkas CSV diunduh.");
    } catch (e) {
      toast.show(e instanceof Error ? e.message : "Ekspor gagal. Coba lagi.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Button variant="primary" icon={<Download size={17} aria-hidden="true" />} disabled={busy || disabled} onClick={run}>
      Ekspor
    </Button>
  );
}
