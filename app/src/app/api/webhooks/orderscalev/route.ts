// POST /api/webhooks/orderscalev — endpoint TETAP untuk webhook Scalev.
//
// Scalev hanya mengizinkan SATU URL webhook per akun, tanpa parameter. Rute
// `/api/webhooks/scalev/<uuid koneksi>` butuh UUID di path sehingga tidak bisa dipakai
// sebagai URL webhook. Rute ini menyelesaikan koneksi live Scalev sendiri:
//   1. cari satu-satunya koneksi Scalev mode live yang punya webhook_secret_ref
//   2. sisanya (verifikasi tanda tangan, dedupe, event_inbox, balasan) diserahkan ke
//      receiveScalevWebhook yang sama, jadi perilakunya identik dengan rute ber-UUID.
// Status 503 saat belum ada subdomain/rahasia → Scalev mengulang, tidak ada event hilang.
import { getPool } from "@/server/db/pool";
import { getEnv } from "@/server/env";
import { maybeOne } from "@/server/db/tx";
import { isJsonContentType, readBodyLimited, receiveScalevWebhook } from "@/server/scalev/webhook";

const headers = { "Cache-Control": "no-store", "Content-Type": "application/json; charset=utf-8" };
const reply = (status: number, body: object) => new Response(JSON.stringify(body), { status, headers });

export async function GET() {
  return reply(200, { status: "siap" });
}

export async function POST(req: Request) {
  const env = getEnv();
  if (env.mode === "demo") return reply(404, { status: "tidak_tersedia" });
  if (!isJsonContentType(req.headers.get("content-type"))) return reply(415, { status: "content_type_harus_json" });
  const raw = await readBodyLimited(req);
  if (raw === "too_large") return reply(413, { status: "isi_terlalu_besar" });

  const pool = getPool();
  const conn = await maybeOne<{ id: string }>(
    pool,
    `select id::text from connections
      where provider = 'scalev' and mode = 'live' and store_id is not null
      order by (webhook_secret_ref is not null) desc, created_at asc
      limit 1`,
  );
  if (!conn) return reply(503, { status: "belum_ada_koneksi_scalev_live" });

  try {
    const r = await receiveScalevWebhook({ pool, mode: env.mode }, { connectionId: conn.id, rawBody: raw, signatureHeaders: req.headers });
    return reply(r.status, r.body);
  } catch {
    return reply(503, { status: "gagal_menyimpan" });
  }
}
