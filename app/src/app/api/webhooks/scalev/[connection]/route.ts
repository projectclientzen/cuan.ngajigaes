// POST /api/webhooks/scalev/<id koneksi>. Hanya pembungkus HTTP; logika di src/server/scalev/webhook.ts.
// Demo: 404. Test: koneksi simulasi. Live: hanya koneksi live dengan rahasia valid.
import { getPool } from "@/server/db/pool";
import { getEnv } from "@/server/env";
import { isJsonContentType, readBodyLimited, receiveScalevWebhook } from "@/server/scalev/webhook";

const headers = { "Cache-Control": "no-store", "Content-Type": "application/json; charset=utf-8" };
const reply = (status: number, body: object) => new Response(JSON.stringify(body), { status, headers });

export async function POST(req: Request, ctx: { params: Promise<{ connection: string }> }) {
  const env = getEnv();
  if (env.mode === "demo") return reply(404, { status: "tidak_tersedia" });
  if (!isJsonContentType(req.headers.get("content-type"))) return reply(415, { status: "content_type_harus_json" });
  const raw = await readBodyLimited(req);
  if (raw === "too_large") return reply(413, { status: "isi_terlalu_besar" });
  const { connection } = await ctx.params;
  try {
    const r = await receiveScalevWebhook({ pool: getPool(), mode: env.mode }, { connectionId: connection, rawBody: raw, signatureHeaders: req.headers });
    return reply(r.status, r.body);
  } catch {
    // Gagal menyimpan: jangan membalas 2xx. Detail galat tidak dikembalikan (dan tidak memuat isi payload).
    return reply(503, { status: "gagal_menyimpan" });
  }
}
