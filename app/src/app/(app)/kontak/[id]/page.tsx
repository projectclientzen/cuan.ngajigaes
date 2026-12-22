import type { Metadata } from "next";
import { PageHeader } from "@/components/PageHeader";
import { sessionPermissions } from "@/features/guard";
import { Forbidden } from "@/features/ui";
import { getEnv } from "@/server/env";
import { ContactDetailView } from "./ContactDetailView";

export const metadata: Metadata = { title: "Detail kontak" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const permissions = await sessionPermissions();
  if (!permissions.includes("contacts.read")) {
    return (
      <>
        <PageHeader title="Kontak" />
        <Forbidden what="data kontak" />
      </>
    );
  }
  return <ContactDetailView id={(await params).id} canWrite={permissions.includes("crm.write")} canPrivacy={permissions.includes("privacy.manage")} canDemo={permissions.includes("demo.control") && getEnv().mode !== "live"} />;
}
