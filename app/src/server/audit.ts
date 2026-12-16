import { randomUUID } from "node:crypto";
import { getEnv } from "./env";
import { getPool } from "./db/pool";
import type { Queryable } from "./db/tx";

/** Peristiwa audit. Jangan mengisi PII atau rahasia; `before`/`after` tetap disaring oleh redactForAudit. */
export interface AuditEvent {
  /** mis. auth.login, auth.login_failed, auth.logout, store.switch, mfa.verify, access.denied, sensitive.targets.write */
  action: string;
  /** jenis objek: session | user | store | permission | order | target | export ... */
  entity: string;
  entityId?: string | null;
  storeUuid?: string | null;
  actorId?: string | null;
  before?: unknown;
  after?: unknown;
  reason?: string | null;
  requestId?: string | null;
}

const SECRET_KEY = /pass|sandi|secret|token|rahasia|otp|^code$|^kode$|phone|telepon|whatsapp|email|nik|cookie|authorization|^login$|^name$|nama|address|alamat|recovery/i;
const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/g;
const DIGITS = /\+?\d[\d\s-]{8,}\d/g;

/** Salin dalam-dalam dan buang nilai yang berpotensi PII/rahasia (berdasarkan nama kunci dan pola email/telepon). */
export function redactForAudit(v: unknown, depth = 0): unknown {
  if (v === null || v === undefined) return null;
  if (depth > 4) return "[dipangkas]";
  if (typeof v === "string") return v.replace(EMAIL, "[email]").replace(DIGITS, "[angka]").slice(0, 300);
  if (typeof v === "number" || typeof v === "boolean") return v;
  if (v instanceof Date) return v.toISOString();
  if (Array.isArray(v)) return v.slice(0, 50).map((x) => redactForAudit(x, depth + 1));
  if (typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      out[k] = SECRET_KEY.test(k) ? "[disembunyikan]" : redactForAudit(val, depth + 1);
    }
    return out;
  }
  return null;
}

/** Tulis ke audit_log (append-only) memakai klien/transaksi pemanggil, sehingga ikut commit atau rollback bersama aksinya. */
export async function audit(q: Queryable, e: AuditEvent): Promise<void> {
  await q.query(
    `insert into audit_log (store_id, actor_id, entity, entity_id, action, before_redacted, after_redacted, reason, request_id)
     values ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $9)`,
    [
      e.storeUuid ?? null,
      e.actorId ?? null,
      e.entity,
      e.entityId ?? null,
      e.action,
      e.before === undefined ? null : JSON.stringify(redactForAudit(e.before)),
      e.after === undefined ? null : JSON.stringify(redactForAudit(e.after)),
      e.reason ? String(redactForAudit(e.reason)) : null,
      e.requestId ?? randomUUID(),
    ],
  );
}

/**
 * Untuk penolakan dan kegagalan, di luar transaksi aksi. Tidak pernah melempar (galat audit tidak boleh mengubah
 * respons) dan tidak menulis apa pun di mode demo (tanpa basis data).
 */
export async function auditBestEffort(e: AuditEvent, q?: Queryable): Promise<void> {
  try {
    if (!q && getEnv().mode === "demo") return;
    await audit(q ?? getPool(), e);
  } catch (err) {
    console.error("[audit] gagal menulis:", err instanceof Error ? err.message : "galat");
  }
}
