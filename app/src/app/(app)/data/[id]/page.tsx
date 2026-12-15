import type { Metadata } from "next";
import { BackLink } from "@/features/BackLink";
import { sessionPermissions } from "@/features/guard";
import { Forbidden } from "@/features/ui";
import { OrderDetailView } from "./OrderDetailView";

export const metadata: Metadata = { title: "Detail order" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const permissions = await sessionPermissions();
  if (!permissions.includes("orders.read")) {
    return (
      <>
        <BackLink href="/data" label="Penjelajah data" />
        <Forbidden what="detail order" />
      </>
    );
  }
  return <OrderDetailView id={id} />;
}
