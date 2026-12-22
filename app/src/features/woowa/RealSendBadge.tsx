"use client";

import { StatusBadge } from "@/components/ui";
import type { LiveStatusDto } from "@/types/woowa";

/** Status saklar "Kirim nyata" satu alur (hanya tampilan; diubah di Pengaturan). */
export function RealSendBadge({ flow, live }: { flow: string; live: LiveStatusDto | null | undefined }) {
  if (!live) return null;
  const on = live.on.includes(flow);
  return <StatusBadge tone={on ? "amber" : "gray"}>{on ? (live.unlocked ? "Kirim nyata: nyala" : "Kirim nyata: nyala (server terkunci)") : "Kirim nyata: mati"}</StatusBadge>;
}
