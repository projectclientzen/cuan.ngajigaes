import type { Metadata } from "next";
import { StagePlaceholder } from "@/components/StagePlaceholder";

export const metadata: Metadata = { title: "Produk & tes" };

export default function Page() {
  return <StagePlaceholder title="Produk & tes" stage="P3" note="Kesiapan, status jual dan eksperimen dikerjakan pada tahap P3." />;
}
