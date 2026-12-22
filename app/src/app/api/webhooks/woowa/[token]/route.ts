// POST /api/webhooks/woowa/<token>. Pembungkus HTTP; logika di src/server/woowa/inbound.ts.
// Demo: 404. Test dan live: token aktif atau sebelumnya (WOOWA_WEBHOOK_TOKEN[_PREVIOUS]); token salah juga 404.
import { clientIp } from "@/server/auth-keys";
import { getPool } from "@/server/db/pool";
import { getEnv } from "@/server/env";
import { readBodyLimited } from "@/server/scalev/webhook";
import { MAX_INBOUND_BYTES, rateLimited, receiveWoowaWebhook, tokenMatches } from "@/server/woowa/inbound";

const headers = { "Cache-Control": "no-store", "Content-Type": "application/json; charset=utf-8" };
const reply = (status: number, body: object) => new Response(JSON.stringify(body), { status, headers });

export async function POST(req: Request, ctx: { params: Promise<{ token: string }> }) {
  if (getEnv().mode === "demo") return reply(404, { status: "tidak_tersedia" });
  // Laju dibatasi hanya untuk token salah: semua webhook sah datang dari satu IP, dan 429 bisa membuat STOP hilang.
  if (!tokenMatches((await ctx.params).token)) {
    return rateLimited(clientIp(req) ?? "tanpa-alamat") ? reply(429, { status: "terlalu_banyak" }) : reply(404, { status: "tidak_ditemukan" });
  }
  const raw = await readBodyLimited(req, MAX_INBOUND_BYTES);
  if (raw === "too_large") return reply(413, { status: "isi_terlalu_besar" });
  try {
    const r = await receiveWoowaWebhook(getPool(), raw);
    return reply(r.status, r.body);
  } catch {
    // Gagal menyimpan: jangan membalas 2xx. Detail galat tidak dikembalikan (bisa memuat isi payload).
    return reply(503, { status: "gagal_menyimpan" });
  }
}
