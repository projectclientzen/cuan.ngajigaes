import { freezeOrders } from "@/domain/order-index";
import type { RawOrder } from "./repo/types";
import type { Dataset } from "./dataset";
import type { AuthContext } from "./auth";

/**
 * Terapkan cakupan produk dan PIC (access_grants) pada dataset toko sebelum dipakai metrik, daftar, ekspor,
 * pencarian dan total mana pun. Memotong di satu tempat berarti hitungan (omzet, total_count) tidak bisa
 * membocorkan baris di luar cakupan. Tanpa pembatasan, dataset dikembalikan apa adanya.
 */
export function scopeDataset(ctx: AuthContext, ds: Dataset): Dataset {
  const g = ctx.grants;
  if (g.products === null && !g.assignedOnly) return ds;

  const prod = new Set((g.products ?? []).map((p) => Number(p.slice(8))));
  const contacts = new Set(g.assignedContacts ?? []);
  // Kunci UUID bila ada (R-38): indeks produk bergeser saat varian baru masuk, di antara autentikasi dan pemuatan data.
  const keys = g.productKeys && new Set(g.productKeys);
  const orderAllowed = (o: RawOrder) => (keys ? o.productKey !== undefined && keys.has(o.productKey) : prod.has(o.product));
  const visible = (o: RawOrder) => orderAllowed(o) || (g.assignedOnly && contacts.has(o.contact));

  const orders = freezeOrders(ds.orders.filter(visible));
  const ids = new Set(orders.map((o) => o.id));
  const orderContacts = new Set(orders.map((o) => o.contact));
  // ID iklan API berbasis indeks daftar iklan, jadi daftar yang dipotong akan menggeser nomor. Selama model iklan
  // per produk belum ada (P4), akun terbatas tidak menerima data iklan (izin ads.read juga dicabut; lihat effectivePermissions).
  const ads: Dataset["ads"] = [];
  const allowed = (p: Dataset["products"][number]) => (keys ? p.key !== undefined && keys.has(p.key) : prod.has(p.id));
  const products = ds.products.filter((p) => allowed(p) || orders.some((o) => o.product === p.id));
  const contactsList = ds.contacts.filter((c) => orderContacts.has(c.id));

  return {
    ...ds,
    products,
    ads,
    orders,
    contacts: contactsList,
    insights: [],
    tasks: ds.tasks.filter((t) => ids.has(t.order)),
    productById: new Map(products.map((p) => [p.id, p])),
    adById: new Map(),
    contactById: new Map(contactsList.map((c) => [c.id, c])),
  };
}
