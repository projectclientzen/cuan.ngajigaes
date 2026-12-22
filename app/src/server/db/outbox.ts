// change_outbox: sumber revisi per toko untuk SSE (migrasi 0007). Lihat eksekusi/P2-DESAIN.md bagian Kontrak.
import { maybeOne, rows, toSafeInt, type Queryable } from "./tx";

export type OutboxKind =
  | "order" | "payment" | "refund" | "intent" | "contact" | "target"
  | "decision" | "source" | "ad" | "product" | "pipeline" | "product_map" | "resync";

/** Nama kanal LISTEN/NOTIFY. Muatan JSON: {"store":"<uuid>","rev":<n>,"kind":"<OutboxKind>"} tanpa PII. */
export const OUTBOX_CHANNEL = "ng_outbox";

/**
 * Tambah satu revisi untuk toko. WAJIB dipanggil dalam transaksi yang sama dengan perubahan datanya
 * (revisi ikut batal bila transaksi dibatalkan; NOTIFY terkirim saat COMMIT).
 */
export async function appendOutbox(tx: Queryable, storeUuid: string, kind: OutboxKind, entityId: string | null, eventId: string | null = null): Promise<number> {
  const r = await maybeOne<{ rev: string }>(tx, "select ng_append_outbox($1, $2, $3, $4)::text as rev", [storeUuid, eventId, kind, entityId]);
  return toSafeInt(r?.rev);
}

export interface OutboxChange {
  revision: number;
  kind: OutboxKind;
  entityId: string | null;
  committedAt: string;
}

/** Perubahan dengan revisi > afterRevision, berurutan. Dasar kejar-ketinggalan (Last-Event-ID). */
export async function listOutboxSince(q: Queryable, storeUuid: string, afterRevision: number, limit = 500): Promise<OutboxChange[]> {
  const r = await rows<{ revision: string; entity_kind: OutboxKind; entity_id: string | null; committed_at: Date }>(
    q,
    "select revision::text, entity_kind, entity_id, committed_at from change_outbox where store_id = $1 and revision > $2 order by change_outbox.revision limit $3",
    [storeUuid, afterRevision, limit],
  );
  return r.map((x) => ({ revision: toSafeInt(x.revision), kind: x.entity_kind, entityId: x.entity_id, committedAt: x.committed_at.toISOString() }));
}

/** Revisi tertinggi dan terendah yang masih tersimpan; {0,0} bila belum ada. */
export async function outboxBounds(q: Queryable, storeUuid: string): Promise<{ min: number; max: number }> {
  const r = await maybeOne<{ min: string | null; max: string | null }>(
    q,
    "select min(revision)::text as min, max(revision)::text as max from change_outbox where store_id = $1",
    [storeUuid],
  );
  return { min: r?.min ? toSafeInt(r.min) : 0, max: r?.max ? toSafeInt(r.max) : 0 };
}
