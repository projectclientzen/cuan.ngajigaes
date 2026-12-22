import type { Consent } from "@/types/crm";

export const STAGE_LABEL: Record<string, string> = {
  prospek: "Prospek masuk",
  checkout_aktif: "Checkout aktif",
  checkout_terhenti: "Checkout terhenti",
  menunggu_bayar: "Menunggu bayar",
  menang: "Lunas / menang",
  hilang: "Ditutup / hilang",
  kandidat: "Kandidat",
  siap_ditawari: "Siap ditawari",
  ditawari: "Ditawari",
  berminat: "Berminat",
  akses_aktif: "Akses aktif",
  onboarding: "Onboarding",
  follow_up: "Follow up",
  minta_testimoni: "Minta testimoni",
  selesai: "Selesai",
};
export const stageLabel = (s: string): string => STAGE_LABEL[s] ?? s;
export const stageTone = (s: string): "green" | "amber" | "gray" | "red" | "blue" =>
  s === "menang" || s === "selesai" ? "green" : s === "hilang" ? "red" : s === "menunggu_bayar" || s === "checkout_terhenti" ? "amber" : s === "berminat" || s === "ditawari" ? "blue" : "gray";

export const CONSENT_LABEL: Record<Consent, string> = { granted: "Aktif", revoked: "Dicabut", none: "Belum ada" };
export const consentTone = (c: Consent): "green" | "red" | "gray" => (c === "granted" ? "green" : c === "revoked" ? "red" : "gray");

export const PIPELINE_STATUS_LABEL = { draft: "Draf", active: "Aktif", paused: "Dijeda", archived: "Diarsipkan" } as const;
export const pipelineTone = (s: string): "green" | "amber" | "gray" => (s === "active" ? "green" : s === "paused" ? "amber" : "gray");

export const KIND_LABEL: Record<string, string> = {
  payment_reminder: "Pengingat bayar",
  checkout_recovery: "Checkout terhenti",
  upsell: "Upsell",
  cross_sell: "Cross-sell",
  acquisition: "Akuisisi",
  custom: "Kustom",
};

export const TASK_KIND_LABEL: Record<string, string> = {
  follow_up: "Tindak lanjut",
  payment_check: "Cek pembayaran",
  consent_check: "Cek izin",
  optout_note: "Catatan henti pesan",
  conflict: "Konflik",
  other: "Lainnya",
  reply: "Balas pelanggan",
};

export const STATE_LABEL: Record<string, string> = { active: "Berjalan", waiting: "Menunggu", held: "Ditahan", done: "Selesai", cancelled: "Dibatalkan", failed: "Gagal" };
export const stateTone = (s: string): "green" | "amber" | "gray" | "red" => (s === "done" ? "green" : s === "waiting" || s === "held" ? "amber" : s === "failed" ? "red" : "gray");
