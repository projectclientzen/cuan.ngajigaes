import type { Metadata } from "next";
import { StagePlaceholder } from "@/components/StagePlaceholder";

export const metadata: Metadata = { title: "Pipeline CRM" };

export default function Page() {
  return <StagePlaceholder title="Pipeline CRM" stage="P5" note="Editor alur dan pemantauan dikerjakan pada tahap P5." />;
}
