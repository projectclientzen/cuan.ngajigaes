import type { Metadata } from "next";
import { Suspense } from "react";
import { PageHeader } from "@/components/PageHeader";
import { sessionPermissions } from "@/features/guard";
import { Forbidden } from "@/features/ui";
import { MonitorView } from "./MonitorView";

export const metadata: Metadata = { title: "Pantau alur" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const permissions = await sessionPermissions();
  if (!permissions.includes("pipelines.read")) {
    return (
      <>
        <PageHeader title="Pantau alur" />
        <Forbidden what="pemantauan alur" />
      </>
    );
  }
  return (
    <Suspense>
      <MonitorView id={(await params).id} canActivate={permissions.includes("pipelines.activate")} canEdit={permissions.includes("pipelines.edit")} />
    </Suspense>
  );
}
