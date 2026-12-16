import type { Metadata } from "next";
import { Suspense } from "react";
import { PageHeader } from "@/components/PageHeader";
import { sessionPermissions } from "@/features/guard";
import { Forbidden } from "@/features/ui";
import { ProdukView } from "./ProdukView";

export const metadata: Metadata = { title: "Produk & tes" };

export default async function Page() {
  const permissions = await sessionPermissions();
  if (!permissions.includes("products.read")) {
    return (
      <>
        <PageHeader title="Produk & tes" />
        <Forbidden what="katalog produk" />
      </>
    );
  }
  return (
    <Suspense>
      <ProdukView permissions={permissions} />
    </Suspense>
  );
}
