import type { Metadata } from "next";
import { Suspense } from "react";
import { PageHeader } from "@/components/PageHeader";
import { sessionPermissions } from "@/features/guard";
import { Forbidden } from "@/features/ui";
import { TasksView } from "./TasksView";

export const metadata: Metadata = { title: "Tugas CS" };

export default async function Page() {
  const permissions = await sessionPermissions();
  if (!permissions.includes("contacts.read")) {
    return (
      <>
        <PageHeader title="Tugas CS" />
        <Forbidden what="tugas CS" />
      </>
    );
  }
  return (
    <Suspense>
      <TasksView canWrite={permissions.includes("crm.write")} />
    </Suspense>
  );
}
