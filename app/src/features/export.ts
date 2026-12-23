"use client";

import { toRequestError } from "./api";

/** POST /api/v1/exports lalu unduh CSV sebagai blob. Mengembalikan nama berkas. */
export async function downloadExport(kind: "orders" | "ads" | "overview" | "finance" | "outside", filters: Record<string, string>): Promise<string> {
  const res = await fetch("/api/v1/exports", {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind, filters }),
  });
  if (!res.ok) throw await toRequestError(res);
  const disp = res.headers.get("Content-Disposition") ?? "";
  const name = /filename="([^"]+)"/.exec(disp)?.[1] ?? `NgajiGaes-${kind}.csv`;
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  return name;
}
