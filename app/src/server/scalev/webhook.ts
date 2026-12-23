// Penerimaan webhook Scalev (inti, tanpa Next). Rute HTTP hanya pembungkus tipis di
// src/app/api/webhooks/scalev/[connection]/route.ts.
//
// Kontrak (P2-DESAIN 6.2): verifikasi tanda tangan pada isi mentah -> SATU transaksi: insert event_inbox
// (on conflict do nothing) + enqueue pekerjaan 'inbox'/'event.apply' (dedupe 'inbox:<id>') -> balas 2xx
// hanya setelah COMMIT. Duplikat tetap 2xx tanpa pekerjaan baru. Tanda tangan salah: simpan karantina, 401.
import { createHash } from "node:crypto";
import type { Pool } from "pg";
import type { AppMode } from "../env";
import { enqueue } from "../db/jobs";
import { maybeOne, withTx } from "../db/tx";
import { resolveSecret, SecretRefError } from "../secrets";
import { PayloadInvalidError } from "./errors";
import { parseEnvelope } from "./payload";
import { signatureScheme, verifySignature, type SignatureScheme } from "./signature";

export const MAX_WEBHOOK_BYTES = 256 * 1024;
/** Rahasia minimum (karakter) agar koneksi tidak berjalan dengan rahasia lemah. */
export const MIN_SECRET_LENGTH = 16;
/** Referensi rahasia bawaan HANYA untuk koneksi simulasi di mode test (berkas lokal yang diabaikan git). */
export const SIM_DEFAULT_SECRET_REF = "local:sim-scalev-webhook";
/** Batas baris karantina tanda tangan salah per koneksi per jam (mencegah pembanjiran tabel). */
export const QUARANTINE_HOURLY_CAP = 500;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface WebhookDeps {
  pool: Pool;
  mode: AppMode;
  now?: () => Date;
  /** Penggantian untuk uji; bawaan membaca env/berkas lokal sesuai referensi. */
  secretResolver?: (ref: string) => string | null;
  scheme?: SignatureScheme;
}

export interface WebhookResult {
  status: number;
  body: { status: string; code?: string };
}

const res = (status: number, s: string, code?: string): WebhookResult => ({ status, body: code ? { status: s, code } : { status: s } });

interface ConnRow {
  id: string;
  store_id: string;
  mode: "simulation" | "live";
  webhook_secret_ref: string | null;
  enabled: boolean;
}

/** Baca badan permintaan dengan batas ukuran. 'too_large' bila melewati batas (aliran dihentikan). */
export async function readBodyLimited(req: Request, max = MAX_WEBHOOK_BYTES): Promise<Buffer | "too_large"> {
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) return "too_large";
  if (!req.body) return Buffer.alloc(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      return "too_large";
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

export const isJsonContentType = (ct: string | null): boolean => /^application\/json\s*(;|$)/i.test(ct ?? "");

/** `business.test_event` — event validasi endpoint dari Scalev, bukan order. */
function isTestEvent(rawBody: Buffer): boolean {
  try {
    const o = JSON.parse(rawBody.toString("utf8")) as { event?: unknown };
    return o?.event === "business.test_event";
  } catch {
    return false;
  }
}

export async function receiveScalevWebhook(
  deps: WebhookDeps,
  args: { connectionId: string; rawBody: Buffer; signatureHeaders: Headers },
): Promise<WebhookResult> {
  const { pool, mode } = deps;
  if (mode === "demo") return res(404, "tidak_tersedia");
  if (!UUID_RE.test(args.connectionId)) return res(404, "tidak_ditemukan");
  const conn = await maybeOne<ConnRow>(
    pool,
    `select id::text, store_id::text, mode, webhook_secret_ref, enabled from connections
      where id = $1 and provider = 'scalev' and store_id is not null`,
    [args.connectionId],
  );
  // Simulasi hanya di mode test, koneksi live hanya di mode live: data tidak boleh bercampur.
  if (!conn || (mode === "live") !== (conn.mode === "live")) return res(404, "tidak_ditemukan");
  // Dimatikan di Pengaturan: 503 supaya Scalev mengulang, tidak ada event yang hilang diam-diam.
  if (!conn.enabled) return res(503, "koneksi_nonaktif", "CONNECTION_DISABLED");

  const ref = conn.webhook_secret_ref ?? (conn.mode === "simulation" ? SIM_DEFAULT_SECRET_REF : null);
  let secret: string | null = null;
  try {
    secret = ref ? (deps.secretResolver ?? ((r) => resolveSecret(r)))(ref) : null;
  } catch (e) {
    if (!(e instanceof SecretRefError)) throw e;
  }
  // Tertutup: tanpa rahasia valid, tidak menerima apa pun (503 agar penyedia mengulang).
  if (!secret || secret.length < MIN_SECRET_LENGTH) return res(503, "webhook_belum_dikonfigurasi", "SECRET_MISSING");

  const scheme = deps.scheme ?? signatureScheme();
  const sha = createHash("sha256").update(args.rawBody).digest("hex");

  // Event uji Scalev: dikirim TANPA signature saat validasi endpoint pertama (docs Scalev:
  // "return any 2xx, otherwise test fails"). Balas 200 tanpa menyimpan — ini bukan order.
  if (args.signatureHeaders.get(scheme.header) === null && isTestEvent(args.rawBody)) {
    return res(200, "test_ok");
  }

  const sigOk = verifySignature(secret, args.rawBody, args.signatureHeaders.get(scheme.header), scheme);

  if (!sigOk) {
    // Isi dari pihak yang tidak terverifikasi tidak disimpan; ID event palsu juga tidak boleh memblokir event asli,
    // jadi kunci karantina diturunkan dari hash isi.
    await quarantine(pool, conn, `quarantine:${sha}`, "unverified", false, { quarantined: true, reason: "signature_invalid", bytes: args.rawBody.length });
    return res(401, "tanda_tangan_tidak_valid", "SIGNATURE_INVALID");
  }

  let envelope: ReturnType<typeof parseEnvelope>;
  let parsed: unknown;
  try {
    try {
      parsed = JSON.parse(args.rawBody.toString("utf8"));
    } catch {
      throw new PayloadInvalidError("Isi webhook bukan JSON.");
    }
    envelope = parseEnvelope(parsed);
  } catch (e) {
    if (!(e instanceof PayloadInvalidError)) throw e;
    // Tanda tangan sah tetapi isi cacat: karantina agar dapat diperiksa; penyedia tidak perlu mengulang.
    await quarantine(pool, conn, `malformed:${sha}`, "malformed", true, { quarantined: true, reason: "payload_invalid", bytes: args.rawBody.length });
    return res(422, "payload_tidak_valid", "PAYLOAD_INVALID");
  }

  const now = (deps.now ?? (() => new Date()))();
  const stored = await withTx(async (tx) => {
    const ins = await maybeOne<{ id: string }>(
      tx,
      `insert into event_inbox (store_id, connection_id, source, external_event_id, kind, occurred_at, received_at, signature_valid, payload, payload_sha256)
       values ($1, $2, 'scalev', $3, $4, $5, $6, true, $7::jsonb, $8)
       on conflict do nothing
       returning id::text`,
      [conn.store_id, conn.id, envelope.uniqueId, envelope.kind, envelope.occurredAt, now, JSON.stringify(parsed), sha],
    );
    if (!ins) return { duplicate: true };
    await enqueue(tx, { queue: "inbox", kind: "event.apply", storeId: conn.store_id, payload: { eventId: ins.id }, dedupeKey: `inbox:${ins.id}` });
    return { duplicate: false };
  }, pool);
  return res(200, stored.duplicate ? "duplikat" : "diterima");
}

async function quarantine(pool: Pool, conn: ConnRow, externalId: string, kind: string, signatureValid: boolean, payload: object): Promise<void> {
  const recent = await maybeOne<{ n: string }>(
    pool,
    "select count(*)::text as n from event_inbox where connection_id = $1 and state = 'quarantined' and received_at > now() - interval '1 hour'",
    [conn.id],
  );
  if (Number(recent?.n ?? 0) >= QUARANTINE_HOURLY_CAP) return;
  await pool.query(
    `insert into event_inbox (store_id, connection_id, source, external_event_id, kind, signature_valid, payload, payload_sha256, state, last_error)
     values ($1, $2, 'scalev', $3, $4, $5, $6::jsonb, $7, 'quarantined', $8)
     on conflict do nothing`,
    [conn.store_id, conn.id, externalId, kind, signatureValid, JSON.stringify(payload), externalId.split(":")[1], signatureValid ? "payload_tidak_valid" : "tanda_tangan_tidak_valid"],
  );
}
