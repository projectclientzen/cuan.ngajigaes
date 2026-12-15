import type { Metadata } from "next";
import { StagePlaceholder } from "@/components/StagePlaceholder";

export const metadata: Metadata = { title: "Target bulanan" };

export default function Page() {
  return <StagePlaceholder title="Target bulanan" stage="P3" note="Riwayat revisi dan bobot harian dikerjakan pada tahap P3." />;
}
