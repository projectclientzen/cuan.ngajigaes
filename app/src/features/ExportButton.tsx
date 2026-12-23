"use client";

import { Download } from "lucide-react";
import { useState } from "react";
import { Button, useToast } from "@/components/ui";
import { downloadExport } from "./export";

/** Tombol primer "Ekspor". */
export function ExportButton({ kind, filters, disabled }: { kind: "orders" | "ads" | "overview" | "finance" | "outside"; filters: Record<string, string>; disabled?: boolean }) {
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  async function run() {
    setBusy(true);
    try {
      await downloadExport(kind, filters);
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
