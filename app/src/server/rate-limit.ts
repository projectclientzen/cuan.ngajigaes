// Batas laju API terautentikasi (R-06). Hitungan di tabel auth_attempts (PostgreSQL), jadi berlaku lintas proses.
// Dipasang di requireSession(req). Login/MFA punya pembatas sendiri (auth-ratelimit.ts); webhook tidak lewat sini.
import { auditBestEffort } from "./audit";
import { clientIp, hmacId } from "./auth-keys";
import { countHit } from "./auth-ratelimit";
import { getPool } from "./db/pool";
import { getEnv } from "./env";

/** Angka usulan, menunggu keputusan pemilik. Jendela tetap: di batas jendela bisa lolos sampai 2x. */
export const RATE_CLASSES = {
  /** POST/PUT/PATCH/DELETE selain kelas di bawah. Per pengguna + toko. */
  mutation: { limit: 60, windowSec: 60 },
  /** Impor CSV dan aktivasinya, sinkron katalog Scalev, audit pixel dan tarik ulang order. Per pengguna + toko. */
  import: { limit: 10, windowSec: 3600 },
  /** Ekspor dan unduhan CSV. Per pengguna + toko. */
  export: { limit: 20, windowSec: 3600 },
  /** GET dengan ?q=. Per pengguna + toko. */
  search: { limit: 120, windowSec: 60 },
  /** Permintaan tanpa sesi sah. Per alamat IP. */
  anon: { limit: 60, windowSec: 60 },
} as const;
/** Aliran SSE serentak per pengguna, dihitung per proses (N proses = sampai N x batas). */
export const SSE_PER_USER = 3;
const SSE_RETRY_SEC = 30;

export type RateClass = keyof typeof RATE_CLASSES;

// Rem darurat dan pencabutan akses tidak boleh tertahan karena kuota habis.
const EXEMPT = /^\/api\/v1\/(auth\/(?!password$)|session$|woowa\/emergency-stop$|(broadcasts|pipelines)\/[^/]+\/(pause|cancel)$)/;

/** Kelas batas sebuah permintaan; null = tidak dibatasi aplikasi. */
export function rateClass(method: string, url: URL): Exclude<RateClass, "anon"> | null {
  const p = url.pathname;
  if (!p.startsWith("/api/v1/")) return null;
  if (method === "GET" || method === "HEAD") return url.searchParams.get("q")?.trim() ? "search" : null;
  if (EXEMPT.test(p)) return null;
  if (/\/(ads\/imports(\/[^/]+\/approve)?|contacts\/tags\/import|products\/sync|ads\/outside\/pixel-audit|integrations\/scalev\/sync)$/.test(p)) return "import";
  if (/\/exports?$/.test(p)) return "export";
  return "mutation";
}

/** Pengali batas untuk uji lokal (NG_RATE_FACTOR >= 1); diabaikan di live. */
function factor(): number {
  const n = Number(process.env.NG_RATE_FACTOR);
  return getEnv().mode !== "live" && n >= 1 ? n : 1;
}

interface Actor {
  user: { id: string };
  storeUuid: string | null;
}

/** Audit tanpa IP atau isi permintaan; dipanggil sekali per jendela agar banjir permintaan tidak membanjiri audit_log. */
async function auditBlocked(cls: string, req: Request, actor: Actor | null, limit: number): Promise<void> {
  await auditBestEffort({
    action: "rate_limit.blocked",
    entity: "rate_limit",
    entityId: cls,
    storeUuid: actor?.storeUuid ?? null,
    actorId: actor?.user.id ?? null,
    reason: "Batas laju tercapai",
    after: { method: req.method, path: new URL(req.url).pathname, limit },
  });
}

/** Hitung permintaan ini; kembalikan detik Retry-After bila melewati batas. Demo tanpa basis data: tidak dibatasi. */
export async function rateLimited(req: Request, actor: Actor | null): Promise<number | null> {
  if (getEnv().mode === "demo") return null;
  let cls: RateClass;
  let who: string;
  if (actor) {
    const c = rateClass(req.method, new URL(req.url));
    if (!c) return null;
    cls = c;
    who = `${actor.user.id}:${actor.storeUuid}`;
  } else {
    // Tanpa alamat klien (tanpa proksi) semua orang akan berbagi satu bucket, jadi tidak dibatasi.
    const ip = clientIp(req);
    if (!ip) return null;
    cls = "anon";
    who = hmacId("ip", ip);
  }
  const { limit: base, windowSec } = RATE_CLASSES[cls];
  const limit = base * factor();
  const now = new Date();
  const { attempts, windowStart } = await countHit(getPool(), `rl:${cls}:${who}`, windowSec, now);
  if (attempts <= limit) return null;
  if (attempts === Math.floor(limit) + 1) await auditBlocked(cls, req, actor, limit);
  return Math.max(1, Math.ceil((windowStart.getTime() + windowSec * 1000 - now.getTime()) / 1000));
}

/** `open` = aliran SSE pengguna yang masih terbuka di proses ini. */
export async function sseLimited(req: Request, actor: Actor, open: number): Promise<number | null> {
  const limit = SSE_PER_USER * factor();
  if (getEnv().mode === "demo" || open < limit) return null;
  // Peramban mencoba lagi tiap beberapa detik: catat sekali per menit saja.
  const { attempts } = await countHit(getPool(), `rl:sse:${actor.user.id}`, 60, new Date());
  if (attempts === 1) await auditBlocked("sse", req, actor, limit);
  return SSE_RETRY_SEC;
}
