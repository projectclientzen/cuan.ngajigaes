import type { Metadata } from "next";
import { StagePlaceholder } from "@/components/StagePlaceholder";

export const metadata: Metadata = { title: "Performa iklan" };

export default function Page() {
  return <StagePlaceholder title="Performa iklan" stage="P1" note="Performa iklan dikerjakan pada tahap P1." />;
}
