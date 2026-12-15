import type { Metadata } from "next";
import { StagePlaceholder } from "@/components/StagePlaceholder";

export const metadata: Metadata = { title: "Penjelajah data" };

export default function Page() {
  return <StagePlaceholder title="Penjelajah data" stage="P1" note="Penjelajah data dikerjakan setelah daftar order P1." />;
}
