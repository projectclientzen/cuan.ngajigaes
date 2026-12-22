// Registri template pesan SIMULASI. Template WooWa nyata (versi, persetujuan, kategori) dimiliki P6;
// P5 hanya memvalidasi bahwa blok pesan menunjuk template dan versi yang ada dan variabelnya lengkap.
// Tidak ada pengiriman: pratinjau dirender lokal.

export const MESSAGE_PURPOSES = ["payment_reminder", "checkout_recovery", "upsell", "cross_sell", "info"] as const;
export type MessagePurpose = (typeof MESSAGE_PURPOSES)[number];

export const PURPOSE_LABEL: Record<MessagePurpose, string> = {
  payment_reminder: "Pengingat pembayaran",
  checkout_recovery: "Pemulihan checkout",
  upsell: "Upsell",
  cross_sell: "Cross-sell",
  info: "Informasi",
};

/** Tujuan transaksional hanya diblokir bila izin dicabut; tujuan promosi wajib berizin aktif (PRD 12). */
export const isMarketingPurpose = (p: MessagePurpose): boolean => p !== "payment_reminder" && p !== "info";

export const VARIABLE_BINDINGS = [
  "contact.first_name",
  "order.external_id",
  "order.amount",
  "order.pay_url",
  "intent.recovery_url",
  "offer.product_name",
  "offer.url",
] as const;
export type VariableBinding = (typeof VARIABLE_BINDINGS)[number];

export const BINDING_LABEL: Record<VariableBinding, string> = {
  "contact.first_name": "Nama depan kontak",
  "order.external_id": "ID order",
  "order.amount": "Nilai order",
  "order.pay_url": "Tautan bayar",
  "intent.recovery_url": "Tautan pemulihan checkout",
  "offer.product_name": "Nama produk penawaran",
  "offer.url": "Tautan penawaran",
};

export interface MessageTemplate {
  key: string;
  version: number;
  purpose: MessagePurpose;
  /** Hanya untuk alur otomatis: isinya mengandaikan konteks pembelian, tidak boleh dipilih di broadcast. */
  flowOnly?: boolean;
  title: string;
  body: string;
  /** Variabel wajib pada body: nama -> pengikat yang diizinkan. */
  variables: Record<string, readonly VariableBinding[]>;
}

const info = (key: string, title: string, body: string): MessageTemplate => ({ key, version: 1, purpose: "info", title, body, variables: { nama: ["contact.first_name"] }, flowOnly: true });

export const MESSAGE_TEMPLATES: readonly MessageTemplate[] = [
  info("aftersales_akses", "Sambutan akses aktif", "Halo {nama}, akses Anda sudah aktif. Silakan mulai belajar dari akun Anda, dan balas pesan ini kalau ada kendala."),
  info("aftersales_progres", "Cek progres belajar", "Halo {nama}, sudah sampai mana belajarnya? Balas pesan ini kalau ada yang mau ditanyakan."),
  info("aftersales_testimoni", "Minta testimoni", "Halo {nama}, boleh ceritakan pengalaman Anda setelah mempelajari materinya? Balas pesan ini, ya."),
  info("webinar_pengingat", "Pengingat webinar", "Halo {nama}, webinar yang Anda daftari segera dimulai. Cek jadwal dan tautan masuk di akun Anda."),
  info("webinar_rekaman", "Rekaman webinar", "Halo {nama}, rekaman webinar sudah bisa ditonton di akun Anda."),
  {
    key: "pengingat_bayar",
    version: 1,
    purpose: "payment_reminder",
    title: "Pengingat pembayaran",
    body: "Halo {nama}, pesanan {order} sebesar {nominal} belum lunas. Selesaikan pembayaran di {tautan}.",
    variables: { nama: ["contact.first_name"], order: ["order.external_id"], nominal: ["order.amount"], tautan: ["order.pay_url"] },
  },
  {
    key: "checkout_pulih",
    version: 1,
    purpose: "checkout_recovery",
    title: "Lanjutkan checkout",
    body: "Halo {nama}, checkout Anda belum selesai. Lanjutkan kapan saja di {tautan}.",
    variables: { nama: ["contact.first_name"], tautan: ["intent.recovery_url"] },
  },
  {
    key: "tawaran_upsell",
    version: 1,
    purpose: "upsell",
    title: "Tawaran paket lengkap",
    body: "Halo {nama}, ada {produk} yang melengkapi pembelian Anda. Lihat detailnya di {tautan}.",
    variables: { nama: ["contact.first_name"], produk: ["offer.product_name"], tautan: ["offer.url"] },
  },
  {
    key: "tawaran_cross_sell",
    version: 1,
    purpose: "cross_sell",
    title: "Tawaran produk pelengkap",
    body: "Halo {nama}, pembaca produk Anda juga menyukai {produk}. Detail di {tautan}.",
    variables: { nama: ["contact.first_name"], produk: ["offer.product_name"], tautan: ["offer.url"] },
  },
];

export const findTemplate = (key: string, version: number): MessageTemplate | undefined =>
  MESSAGE_TEMPLATES.find((t) => t.key === key && t.version === version);

/** Isi pratinjau dari nilai contoh; variabel tak terisi memakai sapaan/teks umum. */
export function renderTemplate(body: string, values: Record<string, string>): string {
  return body.replace(/\{([a-z_]+)\}/g, (_, name: string) => values[name] ?? "…");
}
