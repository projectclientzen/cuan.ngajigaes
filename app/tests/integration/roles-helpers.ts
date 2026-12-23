// Peran database pada cluster uji (R-01): kode aplikasi diuji memakai ngajigaes_app / ngajigaes_worker, bukan superuser.
import { createHash } from "node:crypto";
import { parseDbUrl } from "../../src/server/db/url";
import { ROLES, withUser, type RoleKind } from "../../scripts/lib/roles";

// Diturunkan dari sandi superuser cluster uji (bukan rahasia di repo) dan tetap antar run, karena peran berlaku se-cluster.
const password = (url: string, kind: RoleKind) => createHash("sha256").update(`${decodeURIComponent(parseDbUrl(url).password)}:${ROLES[kind]}`).digest("hex");

export function testRolePasswords(serverUrl: string): Record<RoleKind, string> {
  const host = parseDbUrl(serverUrl).hostname;
  // Memasang sandi peran se-cluster hanya boleh pada cluster uji lokal.
  if (!["127.0.0.1", "localhost", "[::1]", ""].includes(host)) throw new Error("Tes integrasi mengubah sandi peran: hanya untuk PostgreSQL uji lokal.");
  return { migrate: password(serverUrl, "migrate"), app: password(serverUrl, "app"), worker: password(serverUrl, "worker") };
}

/** URL superuser -> URL database yang sama sebagai peran itu. */
export const asRole = (adminUrl: string, kind: RoleKind): string => withUser(adminUrl, ROLES[kind], password(adminUrl, kind));
