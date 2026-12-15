import type { Metadata } from "next";
import { Suspense } from "react";
import { PageHeader } from "@/components/PageHeader";
import { sessionPermissions } from "@/features/guard";
import { Forbidden } from "@/features/ui";
import { TargetView } from "./TargetView";

export const metadata: Metadata = { title: "Target bulanan" };

export default async function Page() {
  const permissions = await sessionPermissions();
  if (!permissions.includes("targets.read")) {
    return (
      <>
        <PageHeader title="Target bulanan" />
        <Forbidden what="target bulanan" />
      </>
    );
  }
  return (
    <Suspense>
      <TargetView />
    </Suspense>
  );
}
