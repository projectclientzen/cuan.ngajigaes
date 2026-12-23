import type { Metadata } from "next";
import { Suspense } from "react";
import { PageHeader } from "@/components/PageHeader";
import { sessionPermissions } from "@/features/guard";
import { Forbidden } from "@/features/ui";
import { DiLuarIklanView } from "./DiLuarIklanView";

export const metadata: Metadata = { title: "Di luar iklan" };

export default async function Page() {
  const permissions = await sessionPermissions();
  if (!permissions.includes("ads.read")) {
    return (
      <>
        <PageHeader title="Di luar iklan" />
        <Forbidden what="data performa iklan" />
      </>
    );
  }
  return (
    <Suspense>
      <DiLuarIklanView canCheckPixel={permissions.includes("settings.write")} />
    </Suspense>
  );
}
