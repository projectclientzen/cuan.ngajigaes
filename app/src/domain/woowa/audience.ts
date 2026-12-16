// Pembentukan audiens broadcast (PRD 11): daftar awal → normalisasi dan deduplikasi nomor → pengecualian satu alasan utama
// per baris → calon akhir. Jumlah selalu cocok: awal = jumlah semua alasan + calon. Murni.
import { normalizePhoneId } from "./phone";
import type { ExclusionReason } from "./types";
import { EXCLUSION_REASONS } from "./types";

export const DEFAULT_FREQ = { maxPromoPer7d: 2 } as const;

export interface Candidate {
  contactId: string;
  name: string;
  /** Nomor mentah dari identitas (format apa pun). null bila kontak tidak punya nomor. */
  rawPhone: string | null;
  consent: "granted" | "revoked" | "none";
  /** Nomor atau profil ini pernah STOP/diblokir. */
  blocked: boolean;
  ownsTarget: boolean;
  /** Promosi yang sudah dikirim ke nomor ini dalam 7 hari terakhir (semua sumber). */
  promoSent7d: number;
  /** Alasan tidak relevan (komplain terbuka, pembayaran menunggu, penawaran lain aktif), bila ada. */
  irrelevant: string | null;
}

export interface AudienceRow {
  contactId: string;
  name: string;
  e164: string | null;
  state: "eligible" | "excluded";
  reason: ExclusionReason | null;
  detail: string | null;
}

export interface AudienceCounts {
  initial: number;
  eligible: number;
  excluded: Record<ExclusionReason, number>;
}

export interface Audience {
  rows: AudienceRow[];
  counts: AudienceCounts;
}

/**
 * Prioritas alasan: kontak tidak valid, lalu blokir (STOP) pada nomor itu lintas profil, lalu duplikat, izin kosong,
 * produk sudah dimiliki, batas frekuensi, tidak relevan. "Blokir dan konflik mengalahkan semua aturan" (PRD 12).
 * Bila beberapa profil memakai nomor yang sama, satu wakil (urutan contactId) yang dinilai; sisanya duplikat.
 * Satu profil yang diblokir memblokir seluruh nomor itu (ERD 9: blokir pada alamat tujuan lintas profil).
 */
export function buildAudience(cands: readonly Candidate[], opts: { maxPromoPer7d?: number; onlyNumbers?: ReadonlySet<string> } = {}): Audience {
  const maxPromo = opts.maxPromoPer7d ?? DEFAULT_FREQ.maxPromoPer7d;
  const sorted = [...cands].sort((a, b) => (a.contactId < b.contactId ? -1 : a.contactId > b.contactId ? 1 : 0));
  const norm = new Map<string, string | null>(sorted.map((c) => [c.contactId, normalizePhoneId(c.rawPhone)]));

  const blockedNumbers = new Set<string>();
  for (const c of sorted) {
    const n = norm.get(c.contactId);
    if (n && (c.blocked || c.consent === "revoked")) blockedNumbers.add(n);
  }

  const seen = new Set<string>();
  const rows: AudienceRow[] = [];
  const excluded = Object.fromEntries(EXCLUSION_REASONS.map((r) => [r, 0])) as Record<ExclusionReason, number>;
  let eligible = 0;

  for (const c of sorted) {
    const e164 = norm.get(c.contactId) ?? null;
    const out = (reason: ExclusionReason | null, detail: string | null = null): void => {
      rows.push({ contactId: c.contactId, name: c.name, e164, state: reason ? "excluded" : "eligible", reason, detail });
      if (reason) excluded[reason]++;
      else eligible++;
    };
    if (!e164) {
      out("invalid_contact", c.rawPhone ? "Nomor tidak dapat dinormalisasi" : "Tidak ada nomor");
      continue;
    }
    if (blockedNumbers.has(e164) || c.blocked) {
      seen.add(e164);
      out("opt_out");
      continue;
    }
    if (seen.has(e164)) {
      out("duplicate");
      continue;
    }
    seen.add(e164);
    if (c.consent !== "granted") out("no_consent");
    else if (c.ownsTarget) out("already_owned");
    else if (c.promoSent7d >= maxPromo) out("frequency_limit", `${c.promoSent7d} promosi dalam 7 hari`);
    else if (c.irrelevant) out("irrelevant", c.irrelevant);
    else if (opts.onlyNumbers && !opts.onlyNumbers.has(e164)) out("irrelevant", "Bukan nomor uji internal");
    else out(null);
  }
  return { rows, counts: { initial: sorted.length, eligible, excluded } };
}

/** Selisih nol bila jumlah cocok: initial = eligible + semua pengecualian. */
export function countsBalance(c: AudienceCounts): boolean {
  return c.initial === c.eligible + Object.values(c.excluded).reduce((a, b) => a + b, 0);
}

/** Kunci pesan deterministik per penerima: sama untuk retry dan klik ganda (ERD 9). */
export const broadcastDedupKey = (broadcastId: string, destKey: string): string => `broadcast:${broadcastId}:${destKey}`;
