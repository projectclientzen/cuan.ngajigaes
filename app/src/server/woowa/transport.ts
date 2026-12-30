// Transport WooWa sebagai antarmuka. Satu-satunya jalan keluar pesan. Di demo/test selalu adaptor tiruan yang hanya
// merekam (tanpa permintaan jaringan ke WooWa atau penyedia WhatsApp mana pun). Adaptor nyata: notifapi.ts.
import type { EvidenceKind } from "@/domain/woowa/types";

export interface SendRequest {
  /** Kunci deterministik per pesan logis; sama pada setiap percobaan ulang (ERD 9). */
  idempotencyKey: string;
  /** E.164. Hanya diteruskan ke transport, tidak pernah dicatat di log aplikasi. */
  to: string;
  text: string;
  template: { key: string; version: number };
  /** Dipanggil adaptor nyata tepat sebelum permintaan kirim, sesudah jeda. false = jangan kirim (STOP, henti darurat, jeda). */
  stillAllowed?: () => Promise<boolean>;
}

/**
 * accepted = diterima penyedia (belum berarti sampai). rejected = penyedia menolak SEBELUM menerima, jadi pasti belum terkirim.
 * timeout = permintaan sudah keluar tetapi balasan tidak ada: pesan mungkin sudah diterima. Jangan dikirim ulang buta.
 */
export type SendResult =
  | { kind: "accepted"; providerRef: string }
  | { kind: "rejected"; retryable: boolean; code: string }
  /** providerRef: penyedia menyebut msg_id tetapi jawabannya tidak bisa dipercaya; dipakai rekonsiliasi status. */
  | { kind: "timeout"; providerRef?: string };

export type LookupResult =
  | { kind: "found"; state: EvidenceKind; providerRef: string; evidenceKey: string }
  | { kind: "not_found" }
  | { kind: "error" };

export interface WoowaTransport {
  readonly name: string;
  /** true = pesan benar-benar keluar; pesan bermode simulasi tidak boleh lewat sini. */
  readonly real?: boolean;
  /** true bila penyedia dapat dicari berdasarkan kunci idempotensi dan not_found berarti pasti belum diterima. */
  readonly authoritativeLookup: boolean;
  /** Bentuk respons kirim terakhir tanpa nilai (maskShape). Kontraknya tidak didokumentasikan; dibaca uji 4a. */
  lastShape?: unknown;
  /** Sesi pengirim siap. false = tahan semua pesan (TRANSPORT_DOWN) tanpa permintaan keluar. */
  ready(): boolean;
  send(req: SendRequest): Promise<SendResult>;
  lookup(idempotencyKey: string): Promise<LookupResult>;
}

/** Dilempar bila adaptor terkunci diminta bekerja. Tidak pernah ada permintaan keluar sebelum ini. */
export class WoowaLockedError extends Error {
  constructor(
    message = "Pengiriman WooWa terkunci.",
    /** Diisi = masalahnya menetap (kunci, akun, perangkat): pengendali memasang henti darurat dengan alasan ini. */
    readonly halt?: string,
  ) {
    super(message);
    this.name = "WoowaLockedError";
  }
}
