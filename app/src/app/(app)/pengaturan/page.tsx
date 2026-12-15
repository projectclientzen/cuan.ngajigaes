import type { Metadata } from "next";
import { StagePlaceholder } from "@/components/StagePlaceholder";

export const metadata: Metadata = { title: "Pengaturan" };

export default function Page() {
  return <StagePlaceholder title="Pengaturan" stage="P1" note="Koneksi dan kontrol simulasi dikerjakan pada tahap P1." />;
}
