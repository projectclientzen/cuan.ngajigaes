import type { Role } from "@/domain/permissions";

export interface DemoUser {
  id: string;
  name: string;
  initials: string;
  role: Role;
}

// Akun sintetis. Hanya valid di APP_MODE demo/test; tidak ada kata sandi.
export const DEMO_USERS: readonly DemoUser[] = [
  { id: "demo-owner", name: "Mas Zen", initials: "MZ", role: "owner" },
  { id: "demo-marketing", name: "Rani", initials: "RA", role: "marketing" },
  { id: "demo-cs", name: "Nisa", initials: "NI", role: "cs" },
  { id: "demo-finance", name: "Dewi", initials: "DW", role: "finance" },
  { id: "demo-viewer", name: "Pengamat", initials: "PG", role: "viewer" },
];

export const DEMO_STORE = { id: "demo", name: "NgajiGaes (simulasi)" } as const;

// Mode test memakai toko hasil seed (`npm run db:seed:test`); kode toko = stores.code.
export const TEST_STORE = { id: "store-demo", name: "NgajiGaes (toko demo, simulasi)" } as const;

/** Toko simulasi bawaan menurut mode. */
export function simStoreFor(mode: "demo" | "test" | "live"): { id: string; name: string } {
  return mode === "test" ? TEST_STORE : DEMO_STORE;
}

export function demoUserByRole(role: Role): DemoUser {
  const u = DEMO_USERS.find((x) => x.role === role);
  if (!u) throw new Error(`Tidak ada akun demo untuk peran ${role}`);
  return u;
}

export function demoUserById(id: string): DemoUser | undefined {
  return DEMO_USERS.find((x) => x.id === id);
}
