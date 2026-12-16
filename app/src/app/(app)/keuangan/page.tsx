import type { Metadata } from "next";
import { Suspense } from "react";
import { PageHeader } from "@/components/PageHeader";
import { sessionPermissions } from "@/features/guard";
import { Forbidden } from "@/features/ui";
import { KeuanganView } from "./KeuanganView";

export const metadata: Metadata = { title: "Keuangan" };

export default async function Page() {
  const permissions = await sessionPermissions();
  if (!permissions.includes("finance.read")) {
    return (
      <>
        <PageHeader title="Keuangan" />
        <Forbidden what="laporan keuangan" />
      </>
    );
  }
  return (
    <Suspense>
      <KeuanganView />
    </Suspense>
  );
}
