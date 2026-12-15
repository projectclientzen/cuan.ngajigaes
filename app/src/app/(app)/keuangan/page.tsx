import type { Metadata } from "next";
import { StagePlaceholder } from "@/components/StagePlaceholder";

export const metadata: Metadata = { title: "Keuangan" };

export default function Page() {
  return <StagePlaceholder title="Keuangan" stage="P3" note="Laba rugi, pencairan dan rekonsiliasi dikerjakan pada tahap P3." />;
}
