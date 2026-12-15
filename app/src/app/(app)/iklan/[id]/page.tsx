import type { Metadata } from "next";
import { BackLink } from "@/features/BackLink";
import { sessionPermissions } from "@/features/guard";
import { Forbidden } from "@/features/ui";
import { Suspense } from "react";
import { AdDetailView } from "./AdDetailView";

export const metadata: Metadata = { title: "Detail iklan" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const permissions = await sessionPermissions();
  if (!permissions.includes("ads.read")) {
    return (
      <>
        <BackLink href="/iklan" label="Performa iklan" />
        <Forbidden what="data performa iklan" />
      </>
    );
  }
  return (
    <Suspense>
      <AdDetailView id={id} />
    </Suspense>
  );
}
