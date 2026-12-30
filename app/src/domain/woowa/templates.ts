// Katalog template WooWa (P6) menggantikan registri simulasi P5 sebagai sumber pengiriman: setiap template punya kategori,
// status persetujuan dan pengikat variabel. Template alur P5 tetap sama persis (key, versi, isi); P6 menambah template
// promo satu kali (broadcast) dan pascapembelian. Pratinjau dirender tanpa data nyata. Murni.
import { MESSAGE_TEMPLATES, type VariableBinding } from "@/domain/pipeline/messages";
import { rp } from "@/domain/format";
import type { OutboundPurpose } from "./types";

export type TemplateCategory = "utility" | "marketing";
export type TemplateStatus = "approved" | "paused" | "retired";

export interface WoowaTemplate {
  key: string;
  version: number;
  purpose: OutboundPurpose;
  /** utility = transaksional (pengingat bayar, pascapembelian); marketing = promosi wajib izin. */
  category: TemplateCategory;
  title: string;
  body: string;
  variables: Record<string, readonly VariableBinding[]>;
  status: TemplateStatus;
  flowOnly?: boolean;
}

const FROM_FLOW: WoowaTemplate[] = MESSAGE_TEMPLATES.map((t) => ({
  key: t.key,
  version: t.version,
  purpose: t.purpose,
  category: t.purpose === "payment_reminder" || t.purpose === "info" ? "utility" : "marketing",
  title: t.title,
  body: t.body,
  variables: t.variables,
  status: "approved" as const,
  flowOnly: t.flowOnly,
}));

export const WOOWA_TEMPLATES: readonly WoowaTemplate[] = [
  ...FROM_FLOW,
  {
    key: "promo_produk",
    version: 1,
    purpose: "promo",
    category: "marketing",
    title: "Promo produk satu kali kirim",
    body: "Halo {nama}, kami punya {produk} untuk Anda. Lihat detail dan penawarannya di {tautan}. Balas STOP untuk berhenti menerima pesan promosi.",
    variables: { nama: ["contact.first_name"], produk: ["offer.product_name"], tautan: ["offer.url"] },
    status: "approved",
  },
  {
    key: "pascabeli_terima_kasih",
    version: 1,
    purpose: "post_purchase",
    category: "utility",
    title: "Konfirmasi setelah pembayaran",
    body: "Halo {nama}, pembayaran pesanan {order} sudah kami terima. Terima kasih sudah berbelanja di NgajiGaes.",
    variables: { nama: ["contact.first_name"], order: ["order.external_id"] },
    status: "approved",
  },
];

export const findWoowaTemplate = (key: string, version: number): WoowaTemplate | undefined =>
  WOOWA_TEMPLATES.find((t) => t.key === key && t.version === version);

const LINK_BINDINGS: readonly VariableBinding[] = ["order.pay_url", "intent.recovery_url", "offer.url"];

export type Bindings = Partial<Record<VariableBinding, string | null>>;

export interface Rendered {
  text: string;
  /** Tautan wajib kosong: pesan harus diblokir (PRD 11: tautan wajib yang tidak valid memblokir pesan). */
  missingLink: boolean;
}

/**
 * Nama depan, atau sapaan umum bila kosong (PRD 11). Nama diketik pembeli di checkout dan nomornya tidak diverifikasi (R-65),
 * jadi hanya kata yang berbentuk nama yang dipakai: tautan, domain, angka dan tanda format WhatsApp tidak pernah ikut
 * terkirim dari nomor bisnis (R-71).
 */
export function firstName(name: string | null | undefined): string {
  const t = (name ?? "").replace(/\*/g, "").trim().split(/\s+/)[0]!.replace(/,+$/, "");
  return /^\p{L}[\p{L}\p{M}'’-]{0,29}\.?$/u.test(t) ? t : "Kak";
}

export function renderMessage(t: WoowaTemplate, b: Bindings): Rendered {
  let missingLink = false;
  const text = t.body.replace(/\{([a-z_]+)\}/g, (_, name: string) => {
    const binding = t.variables[name]?.[0];
    if (!binding) return "…";
    const v = b[binding];
    if (LINK_BINDINGS.includes(binding)) {
      if (!v) {
        missingLink = true;
        return "…";
      }
      return v;
    }
    if (binding === "contact.first_name") return firstName(v);
    if (binding === "order.amount") return v ? rp(Number(v)) : "…";
    return v ?? "…";
  });
  return { text, missingLink };
}

/** Pengikat tautan yang dipakai template (untuk memeriksa kedaluwarsa tautan di store). */
export function linkBindingsOf(t: WoowaTemplate): VariableBinding[] {
  return Object.values(t.variables)
    .map((v) => v[0])
    .filter((v): v is VariableBinding => !!v && LINK_BINDINGS.includes(v));
}

/** Nilai contoh untuk pratinjau: sapaan nama kosong dan tautan kedaluwarsa dapat dilihat tanpa data pelanggan. */
export function previewCases(t: WoowaTemplate): { label: string; text: string; blocked: boolean }[] {
  const base: Bindings = {
    "contact.first_name": "Rahma",
    "order.external_id": "NG15795",
    "order.amount": "180000",
    "order.pay_url": "https://bayar.contoh.test/NG15795",
    "intent.recovery_url": "https://checkout.contoh.test/pulih/abc",
    "offer.product_name": "Paket Fiqih Lengkap",
    "offer.url": "https://toko.contoh.test/paket-fiqih",
  };
  const mk = (label: string, b: Bindings) => {
    const r = renderMessage(t, b);
    return { label, text: r.text, blocked: r.missingLink };
  };
  return [
    mk("Data lengkap", base),
    mk("Nama kosong", { ...base, "contact.first_name": "" }),
    mk("Tautan kosong atau kedaluwarsa", { ...base, "order.pay_url": null, "intent.recovery_url": null, "offer.url": null }),
  ];
}
