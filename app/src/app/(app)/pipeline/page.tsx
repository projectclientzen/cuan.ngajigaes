import type { Metadata } from "next";
import { Suspense } from "react";
import { PageHeader } from "@/components/PageHeader";
import { sessionPermissions } from "@/features/guard";
import { Forbidden } from "@/features/ui";
import { PipelineListView } from "./PipelineListView";

export const metadata: Metadata = { title: "Pipeline CRM" };

export default async function Page() {
  const permissions = await sessionPermissions();
  if (!permissions.includes("pipelines.read")) {
    return (
      <>
        <PageHeader title="Pipeline CRM" />
        <Forbidden what="pipeline CRM" />
      </>
    );
  }
  return (
    <Suspense>
      <PipelineListView canEdit={permissions.includes("pipelines.edit")} />
    </Suspense>
  );
}
