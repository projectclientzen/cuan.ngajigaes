import type { Metadata } from "next";
import { Suspense } from "react";
import { BackLink } from "@/features/BackLink";
import { sessionPermissions } from "@/features/guard";
import { Forbidden } from "@/features/ui";
import { ProductDetailView } from "./ProductDetailView";

export const metadata: Metadata = { title: "Detail produk" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const permissions = await sessionPermissions();
  if (!permissions.includes("products.read")) {
    return (
      <>
        <BackLink href="/produk" label="Produk & tes" />
        <Forbidden what="katalog produk" />
      </>
    );
  }
  return (
    <Suspense>
      <ProductDetailView id={id} />
    </Suspense>
  );
}
