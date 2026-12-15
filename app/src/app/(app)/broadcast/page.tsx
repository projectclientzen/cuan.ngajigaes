import type { Metadata } from "next";
import { StagePlaceholder } from "@/components/StagePlaceholder";

export const metadata: Metadata = { title: "Broadcast" };

export default function Page() {
  return <StagePlaceholder title="Broadcast" stage="P6" note="Draf, persetujuan dan jadwal kirim dikerjakan pada tahap P6. Pengiriman tetap mati pada mode simulasi." />;
}
