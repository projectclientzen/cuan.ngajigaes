import type { Metadata } from "next";
import { StagePlaceholder } from "@/components/StagePlaceholder";

export const metadata: Metadata = { title: "Kontak" };

export default function Page() {
  return <StagePlaceholder title="Kontak" stage="P5" note="Profil kontak dan tugas CS dikerjakan pada tahap P5." />;
}
