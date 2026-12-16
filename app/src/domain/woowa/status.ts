// Mesin status pesan. Status "sampai", "dibaca" dan "dibalas" hanya lahir dari bukti penyedia (PRD 12, FE11).
import type { EvidenceKind, MessageStatus } from "./types";

const PROGRESS: Record<string, number> = { accepted: 1, delivered: 2, read: 3, replied: 4 };

export interface EvidenceResult {
  next: MessageStatus;
  changed: boolean;
}

/**
 * Terapkan satu bukti ke status sekarang. Status hanya maju (accepted < delivered < read < replied); callback terlambat
 * atau ganda tidak memundurkan. Bukti "sampai" atau lebih tinggi juga membuktikan bahwa pesan diterima penyedia,
 * sehingga memulihkan pesan yang hasil permintaannya belum diketahui. Bukti gagal hanya berlaku sebelum ada bukti sampai.
 */
export function applyEvidence(current: MessageStatus, kind: EvidenceKind): EvidenceResult {
  const keep = { next: current, changed: false };
  if (current === "blocked" || current === "cancelled" || current === "queued") {
    // Pesan yang belum pernah keluar tidak boleh berubah karena callback (kemungkinan callback salah alamat).
    return keep;
  }
  if (kind === "failed") {
    if (current === "sending" || current === "unknown" || current === "accepted") return { next: "failed", changed: true };
    return keep;
  }
  const to = PROGRESS[kind] ?? 0;
  const from = PROGRESS[current] ?? 0;
  if (current === "failed") return keep;
  if (to > from) return { next: kind as MessageStatus, changed: true };
  return keep;
}

/** Hanya bukti nyata yang boleh menghasilkan status ini. */
export const needsEvidence = (s: MessageStatus): boolean => s === "delivered" || s === "read" || s === "replied";

/** Tindakan "kirim ulang" tidak ditawarkan saat hasil masih ambigu (BRIEF 7). */
export const canOfferResend = (s: MessageStatus): boolean => s === "failed";
/** Tindakan "periksa status" tersedia untuk pesan yang hasilnya belum diketahui. */
export const canCheckStatus = (s: MessageStatus): boolean => s === "unknown";
