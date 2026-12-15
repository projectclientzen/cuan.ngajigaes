import type { Metadata } from "next";
import { StagePlaceholder } from "@/components/StagePlaceholder";

export const metadata: Metadata = { title: "Ringkasan bisnis" };

export default function Page() {
  return <StagePlaceholder title="Ringkasan bisnis" stage="P1" note="Ringkasan pemilik dikerjakan pada tahap P1." />;
}
