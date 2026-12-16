import type { Metadata } from "next";
import { Suspense } from "react";
import { BackLink } from "@/features/BackLink";
import { sessionPermissions } from "@/features/guard";
import { Forbidden } from "@/features/ui";
import { ExperimentView } from "./ExperimentView";

export const metadata: Metadata = { title: "Detail eksperimen" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const permissions = await sessionPermissions();
  if (!permissions.includes("experiments.read")) {
    return (
      <>
        <BackLink href="/produk" label="Produk & tes" />
        <Forbidden what="eksperimen" />
      </>
    );
  }
  return (
    <Suspense>
      <ExperimentView id={id} />
    </Suspense>
  );
}
