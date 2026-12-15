// Batas akses mengikuti PRD frontend bagian 2. Server selalu memeriksa; UI hanya menyembunyikan.
export const ROLES = ["owner", "marketing", "cs", "finance", "viewer"] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABEL: Record<Role, string> = {
  owner: "Pemilik",
  marketing: "Marketing",
  cs: "CS",
  finance: "Keuangan",
  viewer: "Pengamat",
};

export const PERMISSIONS = [
  "overview.read",
  "orders.read",
  "orders.contact.read", // identitas penuh
  "orders.contact.masked", // identitas tersamarkan
  "ads.read",
  "finance.read",
  "targets.read",
  "targets.write",
  "export.create",
  "settings.read",
  "demo.control",
  "decisions.write", // catat keputusan iklan (catatan internal)
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const GRANTS: Record<Role, readonly Permission[]> = {
  owner: PERMISSIONS,
  // Marketing: kontak tersamarkan, tanpa keuangan penuh dan tanpa ubah target.
  marketing: ["overview.read", "orders.read", "orders.contact.masked", "ads.read", "targets.read", "export.create", "decisions.write"],
  // CS: identitas penuh untuk menindaklanjuti; tanpa keuangan, status bayar atau iklan.
  cs: ["overview.read", "orders.read", "orders.contact.read"],
  // Keuangan: laporan dan target (baca); tidak mengaktifkan alur dan tidak melihat kontak penuh.
  finance: ["overview.read", "orders.read", "orders.contact.masked", "ads.read", "finance.read", "targets.read", "export.create"],
  // Pengamat: hanya agregat, tanpa data mentah atau ekspor.
  viewer: ["overview.read", "targets.read"],
};

export function permissionsOf(role: Role): Permission[] {
  return [...GRANTS[role]];
}

export function can(role: Role, perm: Permission): boolean {
  return GRANTS[role].includes(perm);
}

export function isRole(v: unknown): v is Role {
  return typeof v === "string" && (ROLES as readonly string[]).includes(v);
}
