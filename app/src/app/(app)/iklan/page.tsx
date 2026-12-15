import type { Metadata } from "next";
import { Suspense } from "react";
import { PageHeader } from "@/components/PageHeader";
import { sessionPermissions } from "@/features/guard";
import { Forbidden } from "@/features/ui";
import { IklanView } from "./IklanView";

export const metadata: Metadata = { title: "Performa iklan" };

export default async function Page() {
  const permissions = await sessionPermissions();
  if (!permissions.includes("ads.read")) {
    return (
      <>
        <PageHeader title="Performa iklan" />
        <Forbidden what="data performa iklan" />
      </>
    );
  }
  return (
    <Suspense>
      <IklanView />
    </Suspense>
  );
}
