// Bentuk data pengiriman yang dipakai pengendali, layanan broadcast dan kedua penyimpanan (memori untuk demo, PostgreSQL untuk test).
import type { Audience, AudienceCounts, AudienceRow, Candidate } from "@/domain/woowa/audience";
import type { SendFacts, ServiceRules } from "@/domain/woowa/dispatch";
import type { BroadcastMode, BroadcastStatus, EvidenceKind, MessageSource, MessageStatus, OutboundPurpose } from "@/domain/woowa/types";
import type { LookupResult } from "./transport";

export interface SegmentSpec {
  /** Pembeli (lunas) salah satu produk ini. Kosong = semua pembeli lunas. */
  bought_product_ids: string[];
  /** Produk yang ditawarkan; yang sudah memilikinya dikecualikan. */
  target_product_id: string | null;
  /** Hanya yang lunas dalam N hari terakhir; null = tanpa batas. */
  paid_within_days: number | null;
}

export interface Broadcast {
  id: string;
  storeId: string;
  name: string;
  mode: BroadcastMode;
  templateKey: string;
  templateVersion: number;
  segment: SegmentSpec;
  /** Tautan wajib untuk template promo. */
  linkUrl: string | null;
  linkExpiresAt: Date | null;
  /** E.164 yang disetujui untuk mode uji internal. */
  internalNumbers: string[];
  /** Naik setiap isi diubah; persetujuan terikat pada versi ini. */
  version: number;
  /** Kunci optimis untuk setiap perubahan baris. */
  revision: number;
  status: BroadcastStatus;
  /** Status sebelum dijeda, untuk Lanjut. */
  pausedFrom: BroadcastStatus | null;
  createdBy: string;
  approvedBy: string | null;
  approvedVersion: number | null;
  approvedAt: Date | null;
  scheduledAt: Date | null;
  expiresAt: Date | null;
  audienceFrozenAt: Date | null;
  audienceCounts: AudienceCounts | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface OutMessage {
  id: string;
  storeId: string;
  source: MessageSource;
  /** broadcast id, token id (alur) atau order id (pascapembelian). */
  sourceRef: string;
  broadcastId: string | null;
  contactId: string;
  /** Kunci tujuan (HMAC nomor E.164 ternormalisasi). Dasar serialisasi per tujuan. */
  destKey: string;
  purpose: OutboundPurpose;
  mode: BroadcastMode;
  templateKey: string;
  templateVersion: number;
  dedupKey: string;
  status: MessageStatus;
  holdCode: string | null;
  blockCode: string | null;
  holds: number;
  attempts: number;
  notBefore: Date;
  expiresAt: Date | null;
  providerRef: string | null;
  claimedAt: Date | null;
  acceptedAt: Date | null;
  checkedAt: Date | null;
  lastError: string | null;
  evidenceEventId: string | null;
  resolution: Resolution | null;
  context: { dealId?: string; orderId?: string; intentId?: string; offerProductId?: string; stepKey?: string; defer?: boolean; pausable?: boolean; variables?: Record<string, string> };
  createdAt: Date;
  updatedAt: Date;
}

/** Keputusan pemilik atas pesan yang hasilnya tidak diketahui. */
export type Resolution = "owner_sent" | "owner_not_sent" | "left_unknown";

/** Pengaturan WooWa per toko (B7 dan daftar nomor uji internal B9). */
export interface StorePolicy {
  service: ServiceRules;
  /** E.164. */
  internalNumbers: string[];
}

export type NewMessage = Omit<OutMessage, "resolution" | "id" | "status" | "holdCode" | "blockCode" | "holds" | "attempts" | "providerRef" | "claimedAt" | "acceptedAt" | "checkedAt" | "lastError" | "evidenceEventId" | "createdAt" | "updatedAt">;

export interface MessageEventRow {
  id: string;
  messageId: string | null;
  eventKey: string;
  kind: EvidenceKind | "stop_keyword" | "inbound";
  providerRef: string | null;
  occurredAt: Date;
  recordedAt: Date;
  matched: boolean;
}

export interface SenderState {
  halted: boolean;
  haltedAt: Date | null;
  haltedBy: string | null;
  reason: string | null;
}

/** Isi pesan siap kirim yang dihasilkan dalam kunci tujuan. Tidak disimpan. */
export interface ClaimedSend {
  attempt: number;
  to: string;
  text: string;
  template: { key: string; version: number };
  idempotencyKey: string;
}

export interface DestScope {
  getMessage(id: string): Promise<OutMessage | null>;
  loadSendFacts(m: OutMessage, now: Date): Promise<SendFacts>;
  markBlocked(id: string, code: string, now: Date): Promise<void>;
  /** countHold: hanya penahanan "periksa ulang" (status belum pasti) yang dihitung terhadap batas. */
  markHeld(id: string, code: string, until: Date, now: Date, countHold: boolean): Promise<void>;
  /** queued → sending, attempts+1, catat percobaan. null bila bukan lagi queued (kalah balapan). */
  claimSending(id: string, now: Date): Promise<ClaimedSend | null>;
}

export interface NewBroadcast {
  name: string;
  mode: BroadcastMode;
  templateKey: string;
  templateVersion: number;
  segment: SegmentSpec;
  linkUrl: string | null;
  linkExpiresAt: Date | null;
  internalNumbers: string[];
  expiresAt: Date | null;
  createdBy: string;
}

export interface MessageFilter {
  broadcastId?: string;
  status?: MessageStatus[];
  source?: MessageSource;
  contactId?: string;
  limit?: number;
  offset?: number;
}

export interface StopResult {
  /** true bila event STOP ini sudah pernah diproses (callback ganda). */
  duplicate: boolean;
  blocked: boolean;
  messagesCancelled: number;
  contactsRevoked: number;
  tokensCancelled: number;
}

export interface ProviderEvent {
  eventKey: string;
  kind: EvidenceKind;
  /** Salah satu harus ada untuk memetakan ke pesan. */
  providerRef?: string | null;
  idempotencyKey?: string | null;
  occurredAt: Date;
}

export interface EventResult {
  /** false bila eventKey sudah tercatat (callback ganda). */
  recorded: boolean;
  matched: boolean;
  status: MessageStatus | null;
  messageId: string | null;
}

/**
 * Penyimpanan pengiriman. Dua implementasi dengan perilaku yang sama: memori (demo) dan PostgreSQL (test/live).
 * Semua aturan bisnis ada di layanan dan pengendali; penyimpanan hanya mempertahankan data dan kunci serialisasi.
 */
export interface WoowaStore {
  readonly storeId: string;
  now(): Date;

  listBroadcasts(): Promise<Broadcast[]>;
  getBroadcast(id: string): Promise<Broadcast | null>;
  insertBroadcast(b: NewBroadcast, now: Date): Promise<Broadcast>;
  /** CAS pada revision. null bila revisi tidak cocok (diubah pihak lain). */
  updateBroadcast(id: string, expectedRevision: number, patch: Partial<Broadcast>, now: Date): Promise<Broadcast | null>;

  loadCandidates(spec: SegmentSpec, now: Date): Promise<Candidate[]>;
  replaceRecipients(broadcastId: string, audience: Audience): Promise<void>;
  listRecipients(broadcastId: string, filter?: { reason?: string; limit?: number }): Promise<AudienceRow[]>;

  /** Idempoten menurut dedupKey; mengembalikan jumlah baris yang benar-benar dibuat. */
  insertMessages(list: NewMessage[], now: Date): Promise<number>;
  /**
   * Penjadwalan atomik: ubah status broadcast (CAS pada revision), buat pekerjaan (unik per kunci) dan pesan penerima
   * dalam satu langkah. ok=false bila revisi tidak cocok (klik ganda atau diubah pihak lain): tidak ada yang dibuat.
   */
  scheduleBroadcast(id: string, expectedRevision: number, patch: Partial<Broadcast>, jobKey: string, messages: NewMessage[], now: Date): Promise<{ ok: boolean; inserted: number; jobCreated: boolean }>;
  /** Nama dan nomor (E.164) kontak untuk tampilan tersamarkan dan penentuan tujuan. */
  describeContacts(ids: string[]): Promise<Map<string, { name: string; e164: string | null }>>;
  /** Produk untuk pilihan segmen. */
  listProducts(): Promise<{ id: string; name: string }[]>;
  /** Ringkasan kelayakan kontak untuk layar Broadcast. */
  contactSummary(): Promise<{ contacts: number; granted: number }>;
  /** Pekerjaan penjadwalan satu per broadcast. false bila sudah ada (klik ganda). */
  createJob(key: string, now: Date): Promise<boolean>;
  jobCount(prefix: string): Promise<number>;
  getMessage(id: string): Promise<OutMessage | null>;
  listMessages(f: MessageFilter): Promise<{ items: OutMessage[]; total: number }>;
  countByStatus(f: { broadcastId?: string }): Promise<Record<string, number>>;
  /** Pesan queued yang jatuh tempo, terurut prioritas lalu waktu. */
  dueMessages(now: Date, limit: number): Promise<OutMessage[]>;
  withDestination<T>(destKey: string, fn: (d: DestScope) => Promise<T>): Promise<T>;

  markAccepted(id: string, providerRef: string, now: Date): Promise<void>;
  markUnknown(id: string, code: string, now: Date, providerRef?: string | null): Promise<void>;
  /** Penolakan sementara pasti belum terkirim: kembali ke queued dengan jadwal baru. */
  markRetry(id: string, notBefore: Date, code: string, now: Date): Promise<void>;
  markFailed(id: string, code: string, now: Date): Promise<void>;
  /**
   * Ditolak pemutus (kunci, akun, batas laju) sebelum diterima: jatah percobaan dikembalikan. Penolakan ke-`max` pada pesan
   * yang sama menggagalkannya (GATE_EXHAUSTED) agar tidak menahan antrean selamanya.
   */
  markGated(id: string, notBefore: Date, max: number, now: Date): Promise<"queued" | "failed">;
  /**
   * Hasil pemeriksaan status oleh pengendali (bukan callback). not_found hanya membuka percobaan ulang bila `retryAt` ada
   * (penyedia dapat dicari secara otoritatif); null = tetap unknown atau, bila `exhausted`, gagal.
   */
  applyLookup(id: string, r: LookupResult, o: { retryAt: Date | null; exhausted: boolean }, now: Date): Promise<MessageStatus>;

  recordProviderEvent(e: ProviderEvent, now: Date): Promise<EventResult>;
  /** Batalkan pesan queued sesuai filter. Mengembalikan jumlah. */
  cancelQueued(f: { broadcastId?: string; contactId?: string; destKey?: string; sourceRef?: string; source?: MessageSource }, code: string, now: Date): Promise<number>;
  /** STOP pada satu nomor: blokir tujuan, cabut izin, batalkan antrean lintas kampanye dan alur P5, simpan bukti. */
  stopDestination(e164: string, source: string, evidence: string, now: Date, actor: string | null): Promise<StopResult>;
  /** Hitung pesan yang sedang menggantung (sending/unknown, belum diputuskan) untuk prosedur pemulihan. */
  unresolvedCount(): Promise<number>;
  /**
   * Putusan pemilik atas satu pesan `unknown`, atau `sending` yang diklaim sebelum `staleBefore` (proses mati di tengah kirim).
   * sent = accepted, not_sent = failed. false bila pesan tidak dalam keadaan itu. Tidak pernah mengantrekan ulang.
   */
  resolveUncertain(id: string, outcome: "sent" | "not_sent", r: { note: string; by: string }, staleBefore: Date, now: Date): Promise<boolean>;
  /** Tandai semua pesan menggantung (termasuk `sending` basi) sebagai unknown yang dibiarkan. Mengembalikan jumlah. */
  leaveUnknown(by: string, staleBefore: Date, now: Date): Promise<number>;
  /** Antrean `production` yang dibuat sebelum batas dan sudah jatuh tempo (R-35). */
  countStaleQueue(createdBefore: Date, now: Date): Promise<number>;
  dropStaleQueue(createdBefore: Date, now: Date): Promise<number>;

  /** true bila salah satu nomor E.164 tercatat sebagai nomor kontak di toko mana pun (R-31). */
  matchesContact(e164s: string[]): Promise<boolean>;

  getPolicy(): Promise<StorePolicy>;
  setPolicy(p: StorePolicy, by: string, now: Date): Promise<void>;

  getSender(): Promise<SenderState>;
  setSender(s: SenderState): Promise<void>;
  audit(action: string, entityId: string | null, actor: string | null, detail: Record<string, unknown>, now: Date): Promise<void>;
}

