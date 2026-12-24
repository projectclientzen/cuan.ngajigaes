// Katalog Scalev v3 menjadi daftar varian datar. BENTUK RESPONS BELUM TERVALIDASI terhadap akun nyata, jadi pengurai
// toleran: bidang tak dikenal diabaikan, tetapi amplop daftar, id, nama atau varian yang tidak ditemukan menghentikan
// sinkron (lebih baik tidak mengubah apa pun daripada menandai seluruh katalog hilang). Pesan galat hanya memuat nama kunci.
import { z } from "zod";
import { PayloadInvalidError } from "./errors";
import { parseRupiah } from "./payload";
import type { HttpScalevReadClient } from "./read-client";

export interface VarianKatalog {
  variantId: string;
  productId: string;
  nama: string;
  itemType: string | null;
  jenis: string | null;
  /** null = tidak ada harga yang dikenali; harga lokal tidak ditimpa. */
  harga: number | null;
  ref: string | null;
  /** URL https gambar pertama (varian, lalu produk). */
  gambar?: string | null;
}

export const PAGE_SIZE = 25; // batas atas GET /v3/products
const MAX_PAGES = 400;

const id = z.union([z.string().min(1), z.number().int()]).transform(String);
const teks = z.string().nullish();
const varian = z.object({ id, name: teks, price: z.unknown().optional(), unique_id: teks, sku: teks, images: z.unknown().optional() });
const produk = z.object({ id, name: z.string().trim().min(1), item_type: teks, label: z.unknown().optional(), labels: z.unknown().optional(), variants: z.array(varian).nullish(), images: z.unknown().optional() });
type Produk = z.infer<typeof produk>;

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Obj) : null);
const kunci = (v: unknown): string => (obj(v) ? Object.keys(v as Obj).slice(0, 12).join(", ") : Array.isArray(v) ? "larik" : typeof v);
const takDikenal = (apa: string): PayloadInvalidError => new PayloadInvalidError(`Respons katalog Scalev tidak dikenal: ${apa}. Tidak ada yang diubah.`);

function urai(v: unknown): Produk {
  const p = produk.safeParse(v);
  if (!p.success) throw takDikenal(`produk tanpa ${p.error.issues.map((i) => i.path.join(".")).join(", ")} (kunci: ${kunci(v)})`);
  return p.data;
}

/** Satu halaman daftar produk: { data: [...], next_cursor } atau variasi yang lazim. */
export function uraiHalaman(body: unknown): { items: unknown[]; next: string | null } {
  const root = obj(body);
  const inner = obj(root?.data);
  const items = [body, root?.data, root?.results, inner?.results, inner?.data].find(Array.isArray) as unknown[] | undefined;
  if (!items) throw takDikenal(`daftar produk tidak ditemukan (kunci: ${kunci(body)})`);
  const holder = [root, inner].find((h) => h && "next_cursor" in h);
  const next = holder?.next_cursor == null || holder.next_cursor === "" ? null : String(holder.next_cursor);
  // Halaman penuh atau has_more tanpa kursor = paging memakai nama lain; jangan anggap katalog sudah habis.
  if (!next && ((root?.has_more ?? inner?.has_more) === true || (!holder && items.length >= PAGE_SIZE))) throw takDikenal(`kursor halaman berikutnya tidak ditemukan (kunci: ${kunci(body)})`);
  return { items, next };
}

function namaLabel(v: unknown): string[] {
  if (Array.isArray(v)) return v.flatMap(namaLabel);
  if (typeof v === "string") return [v];
  const n = obj(v)?.name;
  return typeof n === "string" ? [n] : [];
}

const JENIS_ITEM: Record<string, string> = { course: "E-course", digital: "Produk digital", license: "Lisensi", subscription: "Langganan", physical: "Fisik" };

export function jenisDari(itemType: string | null, label: unknown): string | null {
  const s = namaLabel(label).join(" ").toLowerCase();
  if (s.includes("webinar")) return "Webinar";
  if (/e[- ]?book/.test(s)) return "E-book";
  if (/e[- ]?course|kelas|course/.test(s)) return "E-course";
  return (itemType && JENIS_ITEM[itemType.toLowerCase()]) || null;
}

function harga(v: unknown): number | null {
  try {
    return parseRupiah(v, "harga");
  } catch {
    return null;
  }
}

/** URL https pertama dari `images` (teks atau objek ber-url). Bentuk pada respons nyata belum terbukti. */
export function gambarPertama(v: unknown): string | null {
  for (const x of Array.isArray(v) ? v : [v]) {
    const s = typeof x === "string" ? x : (obj(x)?.url ?? obj(x)?.src ?? obj(x)?.image_url);
    if (typeof s !== "string" || s.length > 2000 || !URL.canParse(s)) continue;
    const u = new URL(s);
    if (u.protocol === "https:" && !u.username && !u.password) return u.href;
  }
  return null;
}

function varianDari(p: Produk): VarianKatalog[] {
  const list = p.variants ?? [];
  const jenis = jenisDari(p.item_type ?? null, [p.label, p.labels]);
  return list.map((v) => {
    const sub = v.name?.trim();
    return {
      variantId: v.id,
      productId: p.id,
      nama: (list.length > 1 ? `${p.name} · ${sub || v.id}` : p.name).slice(0, 120),
      itemType: p.item_type ?? null,
      jenis,
      harga: harga(v.price),
      ref: v.unique_id ?? v.sku ?? null,
      gambar: gambarPertama(v.images) ?? gambarPertama(p.images),
    };
  });
}

/** Contoh bentuk respons (nama kunci dan tipe saja, tanpa nilai) untuk divalidasi manusia. */
export function bentuk(v: unknown, depth = 0): unknown {
  if (Array.isArray(v)) return v.length ? [bentuk(v[0], depth + 1)] : [];
  if (obj(v)) return depth > 4 ? "objek" : Object.fromEntries(Object.entries(v as Obj).map(([k, x]) => [k, bentuk(x, depth + 1)]));
  return v === null ? "null" : typeof v;
}

/** Seluruh katalog (semua halaman) diambil SEBELUM ada penulisan ke basis data. */
export async function ambilKatalog(
  client: Pick<HttpScalevReadClient, "listProducts" | "getProduct">,
  storeId: string | null,
  onSample?: (apa: "daftar" | "detail", body: unknown) => void,
  /** Asal nilai storeId, untuk pesan galat (nilainya sendiri tidak dicetak). */
  sumber?: string,
): Promise<VarianKatalog[]> {
  const out = new Map<string, VarianKatalog>();
  const seen = new Set<string>();
  let cursor: string | null = null;
  for (let page = 0; ; page++) {
    if (page >= MAX_PAGES) throw takDikenal(`lebih dari ${MAX_PAGES} halaman`);
    const body = await client.listProducts({ storeId, cursor, pageSize: PAGE_SIZE, sumber });
    if (page === 0) onSample?.("daftar", body);
    const h = uraiHalaman(body);
    for (const item of h.items) {
      let p = urai(item);
      if (!p.variants) {
        const d = await client.getProduct(p.id);
        onSample?.("detail", d);
        p = urai(obj(obj(d)?.data) ?? d);
        if (!p.variants) throw takDikenal(`detail produk tanpa variants (kunci: ${kunci(d)})`);
      }
      for (const v of varianDari(p)) out.set(v.variantId, v);
    }
    if (!h.next) return [...out.values()];
    if (seen.has(h.next)) throw takDikenal("kursor halaman berulang");
    seen.add(h.next);
    cursor = h.next;
  }
}

/** Katalog sintetis untuk mode demo dan test, berbentuk respons daftar dan melewati pengurai yang sama. Tanpa ID atau nama nyata. */
export const KATALOG_SINTETIS = {
  data: [
    { id: "SIM-P1", name: "Adab Harian (contoh simulasi)", item_type: "digital", label: "E-book", variants: [{ id: "SIM-V1", price: "49000.00", unique_id: "SIM-VAR-1" }] },
    { id: "SIM-P2", name: "Belajar Tahsin (contoh simulasi)", item_type: "course", variants: [{ id: "SIM-V2", name: "Rekaman", price: "99000.00" }, { id: "SIM-V3", name: "Pendampingan", price: "199000.00" }] },
    { id: "SIM-P3", name: "Webinar Parenting (contoh simulasi)", item_type: "digital", label: "Webinar", variants: [{ id: "SIM-V4", price: "75000.00" }] },
  ],
  next_cursor: null,
};

export const katalogSintetis = (): Promise<VarianKatalog[]> =>
  ambilKatalog({ listProducts: async () => KATALOG_SINTETIS, getProduct: async () => null }, null);
