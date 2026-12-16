// Templat alur siap salin (PRD 08–10). Salinan selalu menjadi DRAF tanpa penerima aktif.
// Templat tidak mengandung ID produk atau pengguna nyata: pemilik memilihnya di editor, sehingga draf baru
// bisa gagal validasi sampai produk dan PIC diisi (dan itu disengaja).

import type { Definition, EdgeDef, Port, StepDef, StepKind } from "./types";

export const TEMPLATE_IDS = ["payment_reminder", "checkout_recovery", "upsell", "cross_sell"] as const;
export type TemplateId = (typeof TEMPLATE_IDS)[number];

export interface TemplateParams {
  /** Produk asal dan tujuan untuk upsell/cross-sell. */
  source_product_id?: string;
  target_product_id?: string;
  /** PIC tugas (UUID pengguna) atau "deal_owner". */
  assignee_id?: string;
}

export interface TemplateInfo {
  id: TemplateId;
  name: string;
  kind: "payment_reminder" | "checkout_recovery" | "upsell" | "cross_sell";
  summary: string;
  needs_products: boolean;
}

export const TEMPLATES: readonly TemplateInfo[] = [
  { id: "payment_reminder", name: "Pengingat pembayaran", kind: "payment_reminder", summary: "Order dibuat, tunggu 60 menit, cek status bayar dan izin, lalu pengingat.", needs_products: false },
  { id: "checkout_recovery", name: "Checkout terhenti", kind: "checkout_recovery", summary: "Checkout terhenti 30 menit, pastikan belum jadi order, lalu kirim tautan pemulihan.", needs_products: false },
  { id: "upsell", name: "Upsell paket", kind: "upsell", summary: "Dua hari setelah bayar, tawarkan paket lengkap bila belum dimiliki.", needs_products: true },
  { id: "cross_sell", name: "Cross-sell produk", kind: "cross_sell", summary: "Tujuh hari setelah bayar, tawarkan produk pelengkap bila belum dimiliki.", needs_products: true },
];

// Margin kanvas: blok tidak menempel pada tepi dan lencana Pantau tidak terpotong.
const step = (step_key: string, kind: StepKind, label: string, x: number, y: number, config: Record<string, unknown>): StepDef => ({ step_key, kind, label, x: x + 44, y: y + 36, config });
const edge = (from: string, to: string, port: Port): EdgeDef => ({ from, to, port });

const COL = 270;
const ROW = 150;

function reminderVariables() {
  return { nama: "contact.first_name", order: "order.external_id", nominal: "order.amount", tautan: "order.pay_url" };
}

export function buildTemplate(id: TemplateId, p: TemplateParams = {}): Definition {
  const assignee = p.assignee_id ?? "deal_owner";
  const csTask = (x: number, y: number) =>
    step("tugas_cs", "task", "Periksa status", x, y, { title: "Status belum pasti, periksa manual", kind: "payment_check", assignee_id: assignee, due_minutes: 60 });

  if (id === "payment_reminder") {
    return {
      steps: [
        step("mulai", "trigger", "Order dibuat", 0, 0, { event: "order.created" }),
        step("tunggu", "wait", "Tunggu 60 menit", COL, 0, { mode: "duration", amount: 60, unit: "minute", reference: "order_created" }),
        step("cek_bayar", "condition", "Belum lunas?", COL * 2, 0, { match: "all", rules: [{ field: "order.payment_status", op: "eq", value: "unpaid" }], recheck: { minutes: 15, max: 3 } }),
        step("cek_izin", "condition", "Izin tidak dicabut?", COL * 2, ROW, { match: "all", rules: [{ field: "contact.marketing_consent", op: "neq", value: "revoked" }] }),
        step("kirim", "message", "Kirim pengingat bayar", COL * 2, ROW * 2, { connection: "woowa", purpose: "payment_reminder", template: { key: "pengingat_bayar", version: 1 }, variables: reminderVariables() }),
        step("selesai_lunas", "end", "Sudah lunas", COL, ROW, { outcome: "done" }),
        step("selesai_tanpa_pesan", "end", "Selesai tanpa pesan", COL * 3, ROW, { outcome: "cancelled" }),
        step("selesai", "end", "Selesai", COL * 3, ROW * 2, { outcome: "done" }),
        csTask(COL, ROW * 2),
        step("selesai_cs", "end", "Perlu penanganan CS", COL, ROW * 3, { outcome: "needs_cs" }),
      ],
      edges: [
        edge("mulai", "tunggu", "next"),
        edge("tunggu", "cek_bayar", "next"),
        edge("cek_bayar", "cek_izin", "yes"),
        edge("cek_bayar", "selesai_lunas", "no"),
        edge("cek_bayar", "tugas_cs", "unknown"),
        edge("cek_izin", "kirim", "yes"),
        edge("cek_izin", "selesai_tanpa_pesan", "no"),
        edge("cek_izin", "tugas_cs", "unknown"),
        edge("kirim", "selesai", "next"),
        edge("tugas_cs", "selesai_cs", "next"),
      ],
    };
  }

  if (id === "checkout_recovery") {
    return {
      steps: [
        step("mulai", "trigger", "Checkout ditinggalkan", 0, 0, { event: "intent.abandoned" }),
        step("tunggu", "wait", "Tunggu 30 menit", COL, 0, { mode: "duration", amount: 30, unit: "minute", reference: "intent_activity" }),
        step("cek_checkout", "condition", "Masih terhenti?", COL * 2, 0, { match: "all", rules: [{ field: "intent.status", op: "eq", value: "abandoned" }], recheck: { minutes: 15, max: 3 } }),
        step("cek_izin", "condition", "Izin promosi aktif?", COL * 2, ROW, { match: "all", rules: [{ field: "contact.marketing_consent", op: "eq", value: "granted" }] }),
        step("kirim", "message", "Kirim tautan checkout", COL * 2, ROW * 2, { connection: "woowa", purpose: "checkout_recovery", template: { key: "checkout_pulih", version: 1 }, variables: { nama: "contact.first_name", tautan: "intent.recovery_url" } }),
        step("selesai_aktif", "end", "Sudah ada order", COL, ROW, { outcome: "done" }),
        step("selesai_tanpa_pesan", "end", "Selesai tanpa pesan", COL * 3, ROW, { outcome: "cancelled" }),
        step("selesai", "end", "Selesai", COL * 3, ROW * 2, { outcome: "done" }),
        csTask(COL, ROW * 2),
        step("selesai_cs", "end", "Perlu penanganan CS", COL, ROW * 3, { outcome: "needs_cs" }),
      ],
      edges: [
        edge("mulai", "tunggu", "next"),
        edge("tunggu", "cek_checkout", "next"),
        edge("cek_checkout", "cek_izin", "yes"),
        edge("cek_checkout", "selesai_aktif", "no"),
        edge("cek_checkout", "tugas_cs", "unknown"),
        edge("cek_izin", "kirim", "yes"),
        edge("cek_izin", "selesai_tanpa_pesan", "no"),
        edge("cek_izin", "tugas_cs", "unknown"),
        edge("kirim", "selesai", "next"),
        edge("tugas_cs", "selesai_cs", "next"),
      ],
    };
  }

  // upsell dan cross_sell
  const upsell = id === "upsell";
  const kind = upsell ? "upsell" : "cross_sell";
  const src = p.source_product_id ?? "";
  const tgt = p.target_product_id ?? "";
  return {
    steps: [
      step("mulai", "trigger", "Akses produk aktif", 0, 0, { event: "access.granted", ...(src ? { product_ids: [src] } : {}) }),
      step("tunggu", "wait", upsell ? "Tunggu 2 hari" : "Tunggu 7 hari", COL, 0, { mode: "duration", amount: upsell ? 2 : 7, unit: "day", reference: "enter" }),
      step("cek_layak", "condition", upsell ? "Layak upgrade?" : "Belum punya produk?", COL * 2, 0, {
        match: "all",
        rules: [
          { field: "contact.owns_product", op: "is_false", value: tgt },
          { field: "contact.marketing_consent", op: "eq", value: "granted" },
        ],
        recheck: { minutes: 15, max: 3 },
      }),
      step("tawar", "offer", upsell ? "Buat peluang upsell" : "Buat peluang cross-sell", COL * 2, ROW, { kind, source_product_id: src, target_product_id: tgt, priority: upsell ? 100 : 200 }),
      step("kirim", "message", upsell ? "Tawarkan paket lengkap" : "Tawarkan buku pelengkap", COL * 2, ROW * 2, {
        connection: "woowa",
        purpose: kind,
        template: { key: upsell ? "tawaran_upsell" : "tawaran_cross_sell", version: 1 },
        variables: { nama: "contact.first_name", produk: "offer.product_name", tautan: "offer.url" },
        ...(tgt ? { offer_product_id: tgt } : {}),
      }),
      step("lewati", "end", upsell ? "Lewati penawaran" : "Produk sudah dimiliki", COL, ROW, { outcome: "done" }),
      step("selesai", "end", "Selesai", COL * 3, ROW * 2, { outcome: "done" }),
      csTask(COL, ROW * 2),
      step("selesai_cs", "end", "Perlu penanganan CS", COL, ROW * 3, { outcome: "needs_cs" }),
    ],
    edges: [
      edge("mulai", "tunggu", "next"),
      edge("tunggu", "cek_layak", "next"),
      edge("cek_layak", "tawar", "yes"),
      edge("cek_layak", "lewati", "no"),
      edge("cek_layak", "tugas_cs", "unknown"),
      edge("tawar", "kirim", "offered"),
      edge("tawar", "lewati", "skipped"),
      edge("kirim", "selesai", "next"),
      edge("tugas_cs", "selesai_cs", "next"),
    ],
  };
}

/** Alur kosong: hanya pemicu; pengguna menambah blok sendiri. */
export function blankDefinition(): Definition {
  return { steps: [step("mulai", "trigger", "Order dibuat", 0, 0, { event: "order.created" })], edges: [] };
}
