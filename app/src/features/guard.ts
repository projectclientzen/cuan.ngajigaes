import type { Permission } from "@/domain/permissions";
import { currentContext } from "@/server/auth";

/** Izin efektif sesi saat ini untuk Server Component (kosong bila belum masuk). Server tetap memeriksa di API. */
export async function sessionPermissions(): Promise<Permission[]> {
  const ctx = await currentContext({ touch: false });
  return ctx ? ctx.permissions : [];
}
