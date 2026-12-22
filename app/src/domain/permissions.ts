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
  "orders.mark_paid", // tandai lunas manual (PRD 02: CS tidak boleh)
  "settings.write", // ubah pengaturan dan koneksi
  "access.manage", // kelola akses tim dan cabut sesi pengguna lain
  "products.read", // P3: katalog, kesiapan, bundel (kolom HPP/kontribusi menunggu finance.read, belanja menunggu ads.read)
  "products.write", // P3: status jual, cek kesiapan, bundel, PIC produk
  "experiments.read", // P3
  "experiments.write", // P3: buat, ubah, mulai, jeda, simpulkan eksperimen
  "finance.write", // catat biaya, ubah HPP, catat rekonsiliasi pencairan (P3 Keuangan)
  "contacts.read", // daftar dan profil kontak (identitas mengikuti orders.contact.*)
  "crm.write", // hentikan pesan, tag, tugas dan tahap manual
  "pipelines.read", // lihat alur, Pantau dan simulasi
  "pipelines.edit", // ubah draf alur (tidak mengaktifkan)
  "pipelines.activate", // aktifkan, jeda, lanjut, batalkan dan kembalikan versi alur
  "broadcasts.read", // P6: daftar, detail dan hasil broadcast (PRD frontend FE11: pemilik, CS untuk draf)
  "broadcasts.write", // P6: buat dan ubah draf, tinjau audiens
  "broadcasts.approve", // P6: setujui, jadwalkan, lanjutkan, pulihkan setelah henti darurat. Hanya pemilik
  "broadcasts.control", // P6: jeda, batalkan sisa dan henti darurat (menurunkan risiko, jadi CS boleh)
  "ads.reconcile", // A1: input angka Ads Manager dan buat rekonsiliasi Meta 7 hari (keuangan, pemilik)
  "ads.reconcile.review", // A1: tinjau hasil rekonsiliasi (cocok atau selisih). Butuh MFA segar
  "privacy.manage", // A3: koreksi atau hapus data pelanggan, jalankan dan ubah retensi. Hanya pemilik, MFA segar
  "maps.summary", // Peta Produk: angka agregat per tema (tanpa draf, pengaturan atau nama pelanggan)
  "maps.read", // lihat isi tema dan simulasi
  "maps.edit", // simpan draf tema (tidak mengaktifkan)
  "maps.activate", // aktifkan atau arsipkan tema. Hanya pemilik, MFA segar
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const GRANTS: Record<Role, readonly Permission[]> = {
  owner: PERMISSIONS,
  // Marketing: kontak tersamarkan, tanpa keuangan penuh dan tanpa ubah target.
  marketing: ["overview.read", "orders.read", "orders.contact.masked", "ads.read", "targets.read", "export.create", "decisions.write", "contacts.read", "pipelines.read", "maps.summary", "maps.read", "maps.edit"],
  // CS: identitas penuh untuk menindaklanjuti; tanpa keuangan, status bayar atau iklan.
  cs: ["overview.read", "orders.read", "orders.contact.read", "contacts.read", "crm.write", "pipelines.read", "pipelines.edit", "broadcasts.read", "broadcasts.write", "broadcasts.control", "maps.summary", "maps.read"],
  // Keuangan: laporan dan target (baca); tidak mengaktifkan alur dan tidak melihat kontak penuh.
  finance: ["overview.read", "orders.read", "orders.contact.masked", "ads.read", "finance.read", "finance.write", "targets.read", "export.create", "orders.mark_paid"],
  // Pengamat: hanya agregat, tanpa data mentah atau ekspor.
  viewer: ["overview.read", "targets.read", "maps.summary"],
};

// P3 produk dan eksperimen. Pemilik sudah memperoleh semuanya lewat PERMISSIONS. CS dan pengamat tidak melihat katalog.
GRANTS.marketing = [...GRANTS.marketing, "products.read", "experiments.read", "experiments.write"];
GRANTS.finance = [...GRANTS.finance, "products.read", "ads.reconcile", "ads.reconcile.review"];

/** Larangan eksplisit PRD 02 yang tetap berlaku walau peran lain orang itu (selain pemilik) mengizinkannya. */
const csLimited = (roles: readonly Role[]): boolean => roles.includes("cs") && !roles.includes("owner");
const CS_FORBIDDEN: readonly Permission[] = ["orders.mark_paid"];

/** Gabungan izin semua peran (PRD 02: satu orang boleh memegang beberapa peran), dikurangi larangan eksplisit. */
export function permissionsOf(role: Role | readonly Role[]): Permission[] {
  const roles = typeof role === "string" ? [role] : role;
  const all = [...new Set(roles.flatMap((r) => GRANTS[r]))];
  return csLimited(roles) ? all.filter((p) => !CS_FORBIDDEN.includes(p)) : all;
}

/** CS tidak boleh mengekspor kontak massal: berkas ekspornya tidak pernah memuat identitas penuh. */
export function exportPermissions(roles: readonly Role[], permissions: readonly Permission[]): Permission[] {
  return csLimited(roles) ? [...new Set<Permission>([...permissions.filter((p) => p !== "orders.contact.read"), "orders.contact.masked"])] : [...permissions];
}

export function can(role: Role, perm: Permission): boolean {
  return GRANTS[role].includes(perm);
}

export function isRole(v: unknown): v is Role {
  return typeof v === "string" && (ROLES as readonly string[]).includes(v);
}

/**
 * Aksi sensitif (PRD 02 dan 18: "MFA untuk akses sensitif"). Di mode test/live server meminta verifikasi
 * MFA yang masih segar (maxAgeSec) sebelum melakukannya; mode demo dikecualikan karena tidak punya basis data
 * pengguna maupun TOTP (data seluruhnya sintetis dan in-memory). Setiap aksi sensitif dicatat di audit_log.
 */
export const SENSITIVE_PERMISSIONS: Partial<Record<Permission, { maxAgeSec: number; label: string }>> = {
  "targets.write": { maxAgeSec: 15 * 60, label: "ubah target" },
  "export.create": { maxAgeSec: 15 * 60, label: "ekspor data" },
  "settings.write": { maxAgeSec: 10 * 60, label: "ubah pengaturan" },
  "access.manage": { maxAgeSec: 10 * 60, label: "kelola akses" },
  "pipelines.activate": { maxAgeSec: 10 * 60, label: "aktifkan atau ubah status alur" },
  "broadcasts.approve": { maxAgeSec: 10 * 60, label: "setujui atau jadwalkan broadcast" },
  "orders.mark_paid": { maxAgeSec: 10 * 60, label: "tandai lunas manual" },
  "finance.write": { maxAgeSec: 10 * 60, label: "ubah data keuangan" },
  "ads.reconcile.review": { maxAgeSec: 10 * 60, label: "tinjau rekonsiliasi Meta" },
  "privacy.manage": { maxAgeSec: 10 * 60, label: "kelola data pribadi pelanggan" },
  "maps.activate": { maxAgeSec: 10 * 60, label: "aktifkan atau arsipkan Peta Produk" },
};

export function sensitivePolicy(perm: Permission): { maxAgeSec: number; label: string } | null {
  return SENSITIVE_PERMISSIONS[perm] ?? null;
}

/** Akun dengan cakupan terbatas (produk/PIC) kehilangan izin yang bergantung pada total toko atau data iklan (ID iklan berbasis indeks). */
const STORE_WIDE: readonly Permission[] = ["ads.read", "decisions.write", "targets.read", "targets.write", "finance.read", "settings.write", "access.manage", "orders.mark_paid", "demo.control", "pipelines.edit", "pipelines.activate", "broadcasts.read", "broadcasts.write", "broadcasts.approve", "broadcasts.control", "ads.reconcile", "ads.reconcile.review", "privacy.manage", "maps.summary", "maps.read", "maps.edit", "maps.activate"];

export function effectivePermissions(role: Role | readonly Role[], productRestricted: boolean): Permission[] {
  const all = permissionsOf(role);
  return productRestricted ? all.filter((p) => !STORE_WIDE.includes(p)) : all;
}
