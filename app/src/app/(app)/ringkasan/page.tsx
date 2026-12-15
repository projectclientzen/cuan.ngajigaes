import type { Metadata } from "next";
import { Suspense } from "react";
import { sessionPermissions } from "@/features/guard";
import { RingkasanView } from "./RingkasanView";

export const metadata: Metadata = { title: "Ringkasan bisnis" };

export default async function Page() {
  const permissions = await sessionPermissions();
  return (
    <Suspense>
      <RingkasanView permissions={permissions} />
    </Suspense>
  );
}
