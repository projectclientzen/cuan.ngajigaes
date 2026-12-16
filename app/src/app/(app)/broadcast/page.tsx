import type { Metadata } from "next";
import { Suspense } from "react";
import { PageHeader } from "@/components/PageHeader";
import { sessionPermissions } from "@/features/guard";
import { Forbidden } from "@/features/ui";
import { BroadcastListView } from "./BroadcastListView";

export const metadata: Metadata = { title: "Broadcast" };

export default async function Page() {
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
    <Suspense>
      <BroadcastListView canWrite={permissions.includes("broadcasts.write")} canControl={permissions.includes("broadcasts.control")} canApprove={permissions.includes("broadcasts.approve")} canPipelines={permissions.includes("pipelines.read")} />
    </Suspense>
  );
}
