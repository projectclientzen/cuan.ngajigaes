import type { Metadata } from "next";
import { Suspense } from "react";
import { PageHeader } from "@/components/PageHeader";
import { sessionPermissions } from "@/features/guard";
import { Forbidden } from "@/features/ui";
import { DataView } from "./DataView";

export const metadata: Metadata = { title: "Penjelajah data" };

export default async function Page() {
  const permissions = await sessionPermissions();
  if (!permissions.includes("orders.read")) {
    return (
      <>
        <PageHeader title="Penjelajah data" />
        <Forbidden what="data transaksi" />
      </>
    );
  }
  return (
    <Suspense>
      <DataView />
    </Suspense>
  );
}
