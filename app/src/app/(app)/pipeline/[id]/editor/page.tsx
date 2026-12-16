import type { Metadata } from "next";
import { Suspense } from "react";
import { PageHeader } from "@/components/PageHeader";
import { sessionPermissions } from "@/features/guard";
import { Forbidden } from "@/features/ui";
import { EditorShell } from "./EditorShell";

export const metadata: Metadata = { title: "Editor pipeline" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const permissions = await sessionPermissions();
  if (!permissions.includes("pipelines.read")) {
    return (
      <>
        <PageHeader title="Pipeline CRM" />
        <Forbidden what="editor pipeline" />
      </>
    );
  }
  return (
    <Suspense>
      <EditorShell id={(await params).id} canEdit={permissions.includes("pipelines.edit")} canActivate={permissions.includes("pipelines.activate")} />
    </Suspense>
  );
}
