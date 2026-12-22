import type { Metadata } from "next";
import { Suspense } from "react";
import { PageHeader } from "@/components/PageHeader";
import { sessionPermissions } from "@/features/guard";
import { Forbidden } from "@/features/ui";
import { ContactsView } from "./ContactsView";

export const metadata: Metadata = { title: "Kontak" };

export default async function Page() {
  const permissions = await sessionPermissions();
  if (!permissions.includes("contacts.read")) {
    return (
      <>
        <PageHeader title="Kontak" />
        <Forbidden what="data kontak" />
      </>
    );
  }
  return (
    <Suspense>
      <ContactsView canWrite={permissions.includes("crm.write")} />
    </Suspense>
  );
}
