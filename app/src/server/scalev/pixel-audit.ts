// Audit pixel Scalev per toko (hanya membaca Scalev). Yang disimpan hanya agregat (domain/pixel-audit.ts).
// Live memanggil GET /v3/orders; demo dan test memakai fixture sintetis. Demo tanpa basis data menyimpan di memori.
import type { Pool } from "pg";
import type { PixelAudit } from "@/types/api";
import { demoPixelRows } from "@/demo/pixel-orders";
import { PIXEL_WINDOW_DAYS, pixelAudit, pixelTime, type PixelRow } from "@/domain/pixel-audit";
import { audit } from "../audit";
import type { AuthContext } from "../auth";
import { getPool } from "../db/pool";
import { maybeOne, rows, withTx } from "../db/tx";
import type { Env } from "../env";
import { ConnectorDisabledError, DetailUnavailableError, PayloadInvalidError, safeErrorMessage } from "./errors";
import { createReadClientForConnection, type ConnectionForClient, type HttpScalevReadClient } from "./read-client";

/** shortcut: 400 halaman = 10.000 order per pemeriksaan; naikkan atau pindahkan ke job bila toko lebih ramai. */
const MAX_PAGES = 400;
/** Jeda antar halaman agar tidak menghantam batas laju Scalev. */
const PAGE_GAP_MS = 250;

export interface OpsiAudit {
  env: Pick<Env, "mode" | "connectorsEnabled">;
  actorId?: string | null;
  now?: Date;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Semua halaman sampai habis. Berhenti lebih awal hanya bila urutan yang TERAMATI dari halaman pertama selalu dari
 * terbaru ke terlama dan sudah melewati jendela (urutan daftar tidak dijamin dokumen).
 */
export async function ambilBarisPixel(
  client: Pick<HttpScalevReadClient, "listPixelRows">,
  now: Date,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<{ baris: PixelRow[]; truncated: boolean }> {
  const cutoff = now.getTime() - PIXEL_WINDOW_DAYS * 86_400_000;
  const baris: PixelRow[] = [];
  const seen = new Set<string>();
  let cursor: string | null = null;
  let prev = Infinity;
  let newestFirst = true;
  let turun = false; // satu order saja tidak membuktikan urutan
  for (let page = 0; page < MAX_PAGES; page++) {
    if (page > 0) await sleep(PAGE_GAP_MS);
    const body = (await client.listPixelRows(cursor)) as { data?: unknown; next_cursor?: unknown } | null;
    if (!body || !Array.isArray(body.data)) throw new PayloadInvalidError("Daftar order Scalev tidak berbentuk seperti yang diharapkan.");
    for (const x of body.data) {
      const r = (x && typeof x === "object" ? x : {}) as PixelRow;
      // Hanya empat kolom ini yang dipegang; kolom lain dari respons dibuang.
      baris.push({ payment_status: r.payment_status, is_purchase_fb: r.is_purchase_fb, draft_time: r.draft_time, gross_revenue: r.gross_revenue });
      const t = pixelTime(r);
      if (Number.isNaN(t)) continue;
      if (t > prev) newestFirst = false;
      else if (t < prev && prev !== Infinity) turun = true;
      prev = t;
    }
    const next: string = typeof body.next_cursor === "string" || typeof body.next_cursor === "number" ? String(body.next_cursor) : "";
    if (!next || (newestFirst && turun && prev < cutoff)) return { baris, truncated: false };
    if (seen.has(next)) throw new PayloadInvalidError("Kursor daftar order Scalev berulang.");
    seen.add(next);
    cursor = next;
  }
  return { baris, truncated: true };
}

const g = globalThis as { __ngPixelAudit?: Map<string, PixelAudit> };
const memori = () => (g.__ngPixelAudit ??= new Map());

export async function bacaAuditPixel(ctx: AuthContext): Promise<PixelAudit | null> {
  if (!ctx.storeUuid) return memori().get(ctx.storeId) ?? null;
  return (await maybeOne<{ result: PixelAudit }>(getPool(), "select result from scalev_pixel_audits where store_id = $1", [ctx.storeUuid]))?.result ?? null;
}

export async function auditPixelToko(pool: Pool, storeUuid: string, o: OpsiAudit): Promise<PixelAudit> {
  const now = o.now ?? new Date();
  let hasil: PixelAudit;
  if (o.env.mode !== "live") hasil = pixelAudit(demoPixelRows(now), now, { truncated: false, simulated: true });
  else {
    const conn = await maybeOne<ConnectionForClient>(pool, "select id::text, mode, secret_ref, capabilities from connections where store_id = $1 and provider = 'scalev' and mode = 'live' and enabled order by created_at, id limit 1", [storeUuid]);
    if (!o.env.connectorsEnabled || !conn) throw new ConnectorDisabledError("Audit pixel butuh koneksi Scalev live untuk toko ini dan CONNECTORS_ENABLED=true.");
    const client = createReadClientForConnection(conn, o.env, { fetchImpl: o.fetchImpl }) as HttpScalevReadClient;
    const { baris, truncated } = await ambilBarisPixel(client, now, o.sleep);
    hasil = pixelAudit(baris, now, { truncated, simulated: false });
  }
  await withTx(async (tx) => {
    await tx.query(
      `insert into scalev_pixel_audits (store_id, checked_at, result) values ($1, $2, $3::jsonb)
       on conflict (store_id) do update set checked_at = excluded.checked_at, result = excluded.result where scalev_pixel_audits.checked_at <= excluded.checked_at`,
      [storeUuid, now, JSON.stringify(hasil)],
    );
    await audit(tx, { action: "pixel.audit", entity: "store", entityId: storeUuid, storeUuid, actorId: o.actorId ?? null, after: hasil });
  }, pool);
  return hasil;
}

/** Pemeriksaan harian (worker, live): semua toko aktif berkoneksi Scalev live. Galat satu toko tidak menghentikan yang lain. */
export async function auditPixelSemuaToko(pool: Pool, o: OpsiAudit): Promise<{ diperiksa: number; galat: string[] }> {
  const toko = await rows<{ id: string; code: string }>(
    pool,
    `select s.id, s.code from stores s where s.status = 'active'
        and exists (select 1 from connections c where c.store_id = s.id and c.provider = 'scalev' and c.mode = 'live' and c.enabled) order by s.code`,
  );
  const out = { diperiksa: 0, galat: [] as string[] };
  for (const t of toko) {
    try {
      await auditPixelToko(pool, t.id, o);
      out.diperiksa++;
    } catch (e) {
      out.galat.push(`${t.code}: ${safeErrorMessage(e)}`);
    }
  }
  return out;
}

/** "Periksa sekarang". Demo tanpa basis data: fixture di memori. */
export async function periksaPixelSekarang(ctx: AuthContext, env: Env, now = new Date()): Promise<{ ok: true; audit: PixelAudit } | { ok: false; status: number; code: string; message: string }> {
  if (!ctx.storeUuid) {
    const a = pixelAudit(demoPixelRows(now), now, { truncated: false, simulated: true });
    memori().set(ctx.storeId, a);
    return { ok: true, audit: a };
  }
  try {
    return { ok: true, audit: await auditPixelToko(getPool(), ctx.storeUuid, { env, actorId: ctx.user.id, now }) };
  } catch (e) {
    if (e instanceof ConnectorDisabledError) return { ok: false, status: 409, code: "CONNECTOR_DISABLED", message: e.message };
    console.error("[pixel] audit gagal:", safeErrorMessage(e));
    const message = e instanceof DetailUnavailableError || e instanceof PayloadInvalidError ? e.message : "Audit pixel gagal. Hasil lama tidak diubah; coba lagi.";
    return { ok: false, status: 502, code: "PIXEL_AUDIT_FAILED", message };
  }
}
