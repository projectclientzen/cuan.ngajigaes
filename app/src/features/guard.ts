import { permissionsOf, type Permission } from "@/domain/permissions";
import { currentContext } from "@/server/auth";

/** Izin peran sesi saat ini untuk Server Component (kosong bila belum masuk). Server tetap memeriksa di API. */
export async function sessionPermissions(): Promise<Permission[]> {
  const ctx = await currentContext();
  return ctx ? permissionsOf(ctx.role) : [];
}
