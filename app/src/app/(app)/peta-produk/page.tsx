import type { Metadata } from "next";
import { PageHeader } from "@/components/PageHeader";
import { sessionPermissions } from "@/features/guard";
import { Forbidden } from "@/features/ui";
import { MapView } from "./MapView";

export const metadata: Metadata = { title: "Peta Produk" };

export default async function Page() {
  const permissions = await sessionPermissions();
  if (!permissions.includes("maps.summary")) {
    return (
      <>
        <PageHeader title="Peta Produk" />
        <Forbidden what="Peta Produk" />
      </>
    );
  }
  return <MapView />;
}
