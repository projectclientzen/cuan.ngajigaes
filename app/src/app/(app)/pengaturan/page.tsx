import type { Metadata } from "next";
import { PageHeader } from "@/components/PageHeader";
import { sessionPermissions } from "@/features/guard";
import { Forbidden } from "@/features/ui";
import { getEnv } from "@/server/env";
import { PengaturanView } from "./PengaturanView";

export const metadata: Metadata = { title: "Pengaturan" };

export default async function Page() {
  const permissions = await sessionPermissions();
  if (!permissions.includes("settings.read")) {
    return (
      <>
        <PageHeader title="Pengaturan" />
        <Forbidden what="pengaturan" />
      </>
    );
  }
  return <PengaturanView akun={getEnv().mode !== "demo"} />;
}
