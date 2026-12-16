import type { Metadata } from "next";
import { PageHeader } from "@/components/PageHeader";
import { sessionPermissions } from "@/features/guard";
import { Forbidden } from "@/features/ui";
import { BroadcastDetailView } from "./BroadcastDetailView";

export const metadata: Metadata = { title: "Detail broadcast" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const permissions = await sessionPermissions();
  if (!permissions.includes("broadcasts.read")) {
    return (
      <>
        <PageHeader title="Broadcast" />
        <Forbidden what="broadcast" />
      </>
    );
  }
  return (
    <BroadcastDetailView
      id={(await params).id}
      canWrite={permissions.includes("broadcasts.write")}
      canApprove={permissions.includes("broadcasts.approve")}
      canControl={permissions.includes("broadcasts.control")}
      canDemo={permissions.includes("demo.control")}
    />
  );
}
