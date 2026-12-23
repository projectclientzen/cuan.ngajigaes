// GET /api/v1/events: aliran SSE perubahan data toko sesi (P2-DESAIN 6.4). Tanpa PII; hanya jenis data dan revisi.
import { RECHECK_MS, HEARTBEAT_MS, parseAfter } from "@/domain/live";
import { errorJson, requirePermission, tooManyRequests } from "@/server/auth";
import { getEnv } from "@/server/env";
import { liveRegistry, liveSource } from "@/server/live";
import { openLiveStream, type Recheck } from "@/server/live/stream";
import { sseLimited } from "@/server/rate-limit";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Penimpa interval hanya untuk uji lokal; tidak berlaku di live. */
function knob(name: string, fallback: number): number {
  if (getEnv().mode === "live") return fallback;
  const n = Number(process.env[name]);
  return Number.isInteger(n) && n >= 200 ? n : fallback;
}

export async function GET(req: Request): Promise<Response> {
  // EventSource menyambung ulang sendiri, jadi membuka aliran bukan aktivitas pengguna (R-45).
  const a = await requirePermission("overview.read", req, { touch: false });
  if (!a.ok) return a.response;
  const ctx = a.ctx;

  const url = new URL(req.url);
  const after = parseAfter(req.headers.get("last-event-id"), url.searchParams.get("after"));
  if (after === "invalid") return errorJson(400, "BAD_REQUEST", "Revisi terakhir tidak valid.");

  const source = liveSource();
  let store: string | null;
  try {
    store = await source.resolveStore(ctx.storeId, ctx.storeUuid ?? undefined);
  } catch {
    return liveUnavailable();
  }
  if (!store) return errorJson(404, "NOT_FOUND", "Toko tidak ditemukan.");

  // Ditolak, bukan mengusir yang tertua: klien yang diusir langsung menyambung lagi dan tab saling mengusir tanpa henti.
  const wait = await sseLimited(req, ctx, liveRegistry().countUser(ctx.user.id));
  if (wait) return tooManyRequests(wait, "Terlalu banyak tab dengan pembaruan langsung.");
  const attach = liveRegistry().admit(store, ctx.user.id);
  if (!attach) return liveUnavailable();

  let detach: (() => void) | null = null;
  let finished = false;
  const live = openLiveStream({
    source,
    storeCode: ctx.storeId,
    store,
    permissions: ctx.permissions,
    after,
    signal: req.signal,
    heartbeatMs: knob("NG_LIVE_HEARTBEAT_MS", HEARTBEAT_MS),
    recheckMs: knob("NG_LIVE_RECHECK_MS", RECHECK_MS),
    recheck: async (): Promise<Recheck> => {
      const r = await requirePermission("overview.read", req, { touch: false });
      if (!r.ok) return r.response.status === 403 ? "scope" : "revoked";
      const same = r.ctx.storeId === ctx.storeId && r.ctx.user.id === ctx.user.id && r.ctx.permissions.join() === ctx.permissions.join();
      return same ? "ok" : "scope"; // toko atau izin berubah: klien menyambung ulang dengan cakupan baru
    },
    onClose: () => {
      finished = true;
      detach?.();
    },
  });
  detach = attach(live.close);
  if (finished) detach();

  return new Response(live.body, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}

function liveUnavailable(): Response {
  const res = errorJson(503, "LIVE_UNAVAILABLE", "Pembaruan langsung belum tersedia. Coba lagi sebentar.");
  res.headers.set("Retry-After", "5");
  return res;
}
