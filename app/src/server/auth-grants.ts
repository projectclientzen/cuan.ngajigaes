import type { Role } from "@/domain/permissions";
import type { Queryable } from "./db/tx";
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
  /** PIC: hanya kontak yang ditugaskan (contacts.owner_id = pengguna). */
  assignedOnly: boolean;
  /** Indeks kontak (urutan natural per toko, sama dengan repository) yang ditugaskan; null bila tidak assignedOnly. */
  assignedContacts: number[] | null;
}

export const UNRESTRICTED: StoreGrants = { products: null, assignedOnly: false, assignedContacts: null };

export const isRestricted = (g: StoreGrants): boolean => g.products !== null || g.assignedOnly;

/** Gabungan peran pengguna di satu toko (semua baris grant toko itu). */
export function storeRoles(access: StoreAccessRow[], storeUuid: string): Role[] {
  return [...new Set(access.filter((a) => a.storeUuid === storeUuid).flatMap((a) => a.roles))];
}

// Urutan natural yang sama dengan createPostgresRepository: ID numerik API = indeks urut per toko.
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

  let assignedContacts: number[] | null = null;
  if (assignedOnly) {
    const r = await q.query<{ owner_id: string | null }>(
      `select owner_id from contacts where store_id = $1 order by ${NATURAL("external_id")}, id`,
      [storeUuid],
    );
    assignedContacts = [];
    r.rows.forEach((row, i) => {
      if (row.owner_id === userId) assignedContacts!.push(i);
    });
  }
  return { products, assignedOnly, assignedContacts };
}
