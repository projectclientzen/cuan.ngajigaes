import type { Role } from "@/domain/permissions";
import type { Queryable } from "./db/tx";
import type { ContactKey } from "./repo/types";
import type { StoreAccessRow } from "./auth-session";

/**
 * Cakupan data pengguna pada satu toko (turunan access_grants).
 * - unrestricted = products null dan assignedOnly false (grant `store`).
 * - Tanpa grant `store`, baris yang terlihat = baris produk yang diizinkan ATAU kontak yang ditugaskan (gabungan).
 *   Hanya `assigned`: products = [] dan assignedOnly true. Hanya `product`: products berisi ID API (`product-N`).
 */
export interface StoreGrants {
  /** ID produk bentuk API ("product-0"); null = semua produk. */
  products: string[] | null;
  /** UUID produk yang diizinkan. Penyaringan memakai ini (stabil saat katalog berubah); `products` hanya bentuk API-nya. */
  productKeys?: string[];
  /** PIC: hanya kontak yang ditugaskan (contacts.owner_id = pengguna). */
  assignedOnly: boolean;
  /** Kunci kontak yang ditugaskan (UUID dari buildStoreGrants); null bila tidak assignedOnly. */
  assignedContacts: ContactKey[] | null;
}

export const UNRESTRICTED: StoreGrants = { products: null, assignedOnly: false, assignedContacts: null };

export const isRestricted = (g: StoreGrants): boolean => g.products !== null || g.assignedOnly;

/** Gabungan peran pengguna di satu toko (semua baris grant toko itu). */
export function storeRoles(access: StoreAccessRow[], storeUuid: string): Role[] {
  return [...new Set(access.filter((a) => a.storeUuid === storeUuid).flatMap((a) => a.roles))];
}

// Urutan natural yang sama dengan createPostgresRepository: ID produk API = indeks urut per toko.
const NATURAL = (col: string) => `length(coalesce(${col}, '')), ${col}`;

export async function buildStoreGrants(q: Queryable, userId: string, storeUuid: string, access: StoreAccessRow[]): Promise<StoreGrants | null> {
  const mine = access.filter((a) => a.storeUuid === storeUuid);
  if (mine.length === 0) return null;
  if (mine.some((a) => a.scope === "store")) return UNRESTRICTED;

  const assignedOnly = mine.some((a) => a.scope === "assigned");
  const productIds = new Set(mine.filter((a) => a.scope === "product" && a.productId).map((a) => a.productId!));

  let products: string[] | null = null;
  if (productIds.size > 0 || assignedOnly) {
    products = [];
    if (productIds.size > 0) {
      const r = await q.query<{ product_id: string }>(
        `select product_id from product_map where store_id = $1 order by ${NATURAL("external_variant_id")}`,
        [storeUuid],
      );
      r.rows.forEach((row, i) => {
        if (productIds.has(row.product_id)) products!.push(`product-${i}`);
      });
    }
  }

  let assignedContacts: ContactKey[] | null = null;
  if (assignedOnly) {
    const r = await q.query<{ id: string }>("select id from contacts where store_id = $1 and owner_id = $2", [storeUuid, userId]);
    assignedContacts = r.rows.map((row) => row.id);
  }
  return { products, productKeys: products === null ? undefined : [...productIds], assignedOnly, assignedContacts };
}
