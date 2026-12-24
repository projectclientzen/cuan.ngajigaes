import { demoUserById, simStoreFor, type DemoUser } from "@/demo/users";
import { effectivePermissions, permissionsOf, sensitivePolicy, type Permission, type Role } from "@/domain/permissions";
import type { ApiError } from "@/types/api";
import { audit, auditBestEffort } from "./audit";
import { buildStoreGrants, isRestricted, storeRoles, UNRESTRICTED, type StoreGrants } from "./auth-grants";
import { mfaStatus, verifyMfa } from "./auth-mfa";
import { MFA_POLICY, clearBucket, recordFailure, retryAfterSec } from "./auth-ratelimit";
import { loadAccess, markMfaVerified, resolveSession, revokeSession, setSessionStore, type AuthOpts } from "./auth-session";
import { getPool } from "./db/pool";
import type { Queryable } from "./db/tx";
import { getEnv } from "./env";
import { HEADER_LATAR } from "@/domain/live";
import { rateLimited } from "./rate-limit";
import { getSession } from "./session";

export function json(data: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("Cache-Control", "private, no-store");
  headers.append("Vary", "Cookie");
  return Response.json(data, { ...init, headers });
}

export function errorJson(status: number, code: string, message: string, headers?: HeadersInit): Response {
  const body: ApiError = { error: { code, message } };
  return json(body, { status, headers });
}

export function tooManyRequests(retryAfterSec: number, what = "Terlalu banyak permintaan."): Response {
  const wait = retryAfterSec > 90 ? `${Math.ceil(retryAfterSec / 60)} menit` : `${retryAfterSec} detik`;
  return errorJson(429, "RATE_LIMITED", `${what} Coba lagi dalam ${wait}.`, { "Retry-After": String(retryAfterSec) });
}

export interface AuthUser {
  /** UUID pengguna (test/live) atau ID akun demo ("demo-owner"). */
  id: string;
  login: string;
  name: string;
  initials: string;
  /** Peran utama = roles[0]; hanya label. Keputusan akses memakai AuthContext.permissions. */
  role: Role;
  /** Semua peran pengguna di toko sesi. */
  roles: Role[];
}

/**
 * Konteks akses per permintaan (P2-DESAIN 6.1). `storeId` adalah kode toko dan HANYA berasal dari sesi dan grant;
 * tidak pernah dari parameter permintaan. `permissions` sudah memperhitungkan cakupan terbatas (produk/PIC).
 */
export interface AuthContext {
  user: AuthUser;
  role: Role;
  storeId: string;
  /** UUID toko; null pada mode demo (tanpa basis data). */
  storeUuid: string | null;
  grants: StoreGrants;
  permissions: Permission[];
  simulation: boolean;
  /** id auth_sessions; null pada mode demo. */
  sessionId: string | null;
  mfaVerifiedAt: Date | null;
  /** Sesi dari sandi sementara: tanpa izin apa pun sampai sandi diganti. */
  mustChangePassword?: boolean;
  /** Pemilik yang sesinya belum lolos kode authenticator (R-48): tanpa izin apa pun sampai lolos. */
  mustVerifyMfa?: boolean;
}

export type Auth = { ok: true; ctx: AuthContext } | { ok: false; response: Response };

/** Izin efektif (peran dikurangi pembatasan cakupan). Gunakan ini, bukan can(ctx.role, ...), untuk keputusan akses data. */
export const ctxCan = (ctx: AuthContext, perm: Permission): boolean => ctx.permissions.includes(perm);

/** Konteks akun simulasi tanpa DB (mode demo; juga dipakai tes yang memanggil builder langsung). */
export function simulationContext(user: DemoUser, storeId: string, simulation = true): AuthContext {
  return {
    user: { id: user.id, login: user.id, name: user.name, initials: user.initials, role: user.role, roles: [user.role] },
    role: user.role,
    storeId,
    storeUuid: null,
    grants: UNRESTRICTED,
    permissions: permissionsOf(user.role),
    simulation,
    sessionId: null,
    mfaVerifiedAt: null,
  };
}

function demoContext(s: { userId?: string; role?: Role; storeId?: string; simulation?: boolean }): AuthContext | null {
  const user = s.userId ? demoUserById(s.userId) : undefined;
  if (!user || s.role !== user.role || !s.storeId) return null;
  return simulationContext(user, s.storeId, s.simulation === true);
}

/**
 * Baca sesi untuk Server Component dan rute; null bila belum masuk atau sesi tidak sah.
 * Demo: cookie berisi akun simulasi tanpa DB. Test/live: cookie hanya membawa id sesi; keabsahan,
 * peran dan grant dibaca dari PostgreSQL pada setiap permintaan sehingga pencabutan berlaku seketika.
 */
export async function currentContext(opts: AuthOpts = {}): Promise<AuthContext | null> {
  const s = await getSession();
  if (getEnv().mode === "demo") return demoContext(s);
  if (!s.sid) return null;

  const pool = getPool();
  const r = await resolveSession(pool, s.sid, new Date(), opts);
  if (!r) return null;
  const access = await loadAccess(pool, r.user.id);

  let storeUuid = r.storeUuid;
  let grants = storeUuid ? await buildStoreGrants(pool, r.user.id, storeUuid, access) : null;
  if (!grants || !storeUuid) {
    // Belum memilih toko atau grant toko aktif dicabut: pindah ke toko pertama yang masih diizinkan.
    const first = access[0];
    if (!first) {
      await revokeSession(pool, r.sessionId, "store_revoked");
      return null;
    }
    storeUuid = first.storeUuid;
    grants = await buildStoreGrants(pool, r.user.id, storeUuid, access);
    await setSessionStore(pool, r.sessionId, storeUuid);
  }
  const store = access.find((a) => a.storeUuid === storeUuid)!;
  const roles = storeRoles(access, storeUuid);
  const role = roles[0]!;
  const mustVerifyMfa = r.user.roles.includes("owner") && !r.mfaVerifiedAt && !r.viaTrustedDevice;
  return {
    user: { id: r.user.id, login: r.user.login, name: r.user.name, initials: r.user.initials, role, roles },
    role,
    storeId: store.code,
    storeUuid,
    grants: grants!,
    // Kontrol skenario demo tidak ada di live (rutenya 404), jadi izinnya juga tidak diberikan dan tombolnya tidak tampil.
    permissions: r.user.mustChangePassword || mustVerifyMfa ? [] : effectivePermissions(roles, isRestricted(grants!)).filter((p) => p !== "demo.control" || getEnv().mode !== "live"),
    simulation: getEnv().simulation,
    sessionId: r.sessionId,
    mfaVerifiedAt: r.mfaVerifiedAt,
    mustChangePassword: r.user.mustChangePassword,
    mustVerifyMfa,
  };
}

const FORBIDDEN_MSG = "Anda tidak memiliki akses ke data ini.";
const forbidden = () => errorJson(403, "FORBIDDEN", FORBIDDEN_MSG);

/** Toko hanya boleh berasal dari sesi. Parameter permintaan yang menyebut toko lain ditolak dan dicatat (U12/F13). */
export async function guardRequestedStore(ctx: AuthContext, req: Request): Promise<Response | null> {
  const url = new URL(req.url);
  const asked = ["store_id", "store", "storeId"].map((k) => url.searchParams.get(k)).concat(req.headers.get("x-store-id"));
  const other = asked.find((v) => v && v !== ctx.storeId);
  if (!other) return null;
  await auditBestEffort({
    action: "access.denied",
    entity: "store",
    entityId: other.slice(0, 80),
    storeUuid: ctx.storeUuid,
    actorId: ctx.storeUuid ? ctx.user.id : null,
    reason: "Permintaan menyebut toko selain toko sesi",
    after: { path: url.pathname, method: req.method },
  });
  return errorJson(403, "FORBIDDEN_STORE", "Anda tidak memiliki akses ke toko ini.");
}

/** Tolak input toko dalam body (mis. filters.store_id) yang berbeda dari toko sesi. */
export async function guardStoreInput(ctx: AuthContext, input: Record<string, unknown>, where: string): Promise<Response | null> {
  const asked = ["store_id", "store", "storeId"].map((k) => input[k]).find((v) => typeof v === "string" && v !== ctx.storeId);
  if (typeof asked !== "string") return null;
  await auditBestEffort({
    action: "access.denied",
    entity: "store",
    entityId: asked.slice(0, 80),
    storeUuid: ctx.storeUuid,
    actorId: ctx.storeUuid ? ctx.user.id : null,
    reason: "Input menyebut toko selain toko sesi",
    after: { where },
  });
  return errorJson(403, "FORBIDDEN_STORE", "Anda tidak memiliki akses ke toko ini.");
}

export async function requireSession(req?: Request, opts: AuthOpts = {}): Promise<Auth> {
  const latar = req?.headers.get(HEADER_LATAR) === "1";
  const ctx = await currentContext(latar ? { ...opts, touch: false } : opts);
  // touch=false = permintaan latar (pemeriksaan ulang SSE, pita alarm): tidak dihitung per pengguna; tanpa sesi tetap dibatasi.
  const wait = req && (opts.touch !== false || !ctx) ? await rateLimited(req, ctx) : null;
  if (wait) return { ok: false, response: tooManyRequests(wait) };
  if (!ctx) return { ok: false, response: errorJson(401, "UNAUTHENTICATED", "Sesi tidak ditemukan atau sudah berakhir.") };
  // Urutannya: sandi sementara diganti dulu, baru authenticator. Rute alur masuk menyebut pengecualiannya sendiri.
  if (ctx.mustChangePassword) {
    if (!opts.gantiSandi) return { ok: false, response: errorJson(403, "PASSWORD_CHANGE_REQUIRED", "Ganti sandi sementara Anda lebih dulu di /masuk/sandi.") };
  } else if (ctx.mustVerifyMfa && !opts.alurMfa) {
    const m = await requireFreshMfa(ctx, 0, { action: "session", label: "akun pemilik" });
    if (!m.ok) return m;
  }
  if (req) {
    const bad = await guardRequestedStore(ctx, req);
    if (bad) return { ok: false, response: bad };
  }
  return { ok: true, ctx };
}

/**
 * 403 tanpa membocorkan data atau alasan rinci; penolakan dicatat. Izin sensitif (SENSITIVE_PERMISSIONS)
 * otomatis menuntut MFA segar di test/live, sehingga tidak ada rute sensitif yang lupa memeriksanya.
 */
export async function requirePermission(perm: Permission, req?: Request, opts: AuthOpts = {}): Promise<Auth> {
  const a = await requireSession(req, opts);
  if (!a.ok) return a;
  const { ctx } = a;
  if (!ctxCan(ctx, perm)) {
    await auditBestEffort({
      action: "access.denied",
      entity: "permission",
      entityId: perm,
      storeUuid: ctx.storeUuid,
      actorId: ctx.storeUuid ? ctx.user.id : null,
      reason: "Izin peran tidak mencukupi",
      after: { role: ctx.user.roles.join("+"), path: req ? new URL(req.url).pathname : null },
    });
    return { ok: false, response: forbidden() };
  }
  const policy = sensitivePolicy(perm);
  if (policy) {
    const m = await requireFreshMfa(ctx, policy.maxAgeSec, { action: perm, label: policy.label });
    if (!m.ok) return m;
    await auditBestEffort({
      action: "sensitive.access",
      entity: "permission",
      entityId: perm,
      storeUuid: ctx.storeUuid,
      actorId: ctx.storeUuid ? ctx.user.id : null,
      after: { path: req ? new URL(req.url).pathname : null, method: req?.method ?? null },
    });
  }
  return a;
}

export type Step = { ok: true } | { ok: false; response: Response };

/**
 * Aksi sensitif butuh verifikasi MFA yang masih segar (maxAgeSec). Demo dikecualikan (tanpa DB/TOTP; data sintetis).
 * Belum terdaftar → MFA_ENROLL_REQUIRED, sudah terdaftar tetapi tidak segar → MFA_REQUIRED; keduanya 403 dan dicatat.
 */
export async function requireFreshMfa(ctx: AuthContext, maxAgeSec: number, opts: { action?: string; label?: string; now?: Date } = {}): Promise<Step> {
  if (getEnv().mode === "demo") return { ok: true };
  const now = opts.now ?? new Date();
  if (ctx.mfaVerifiedAt && now.getTime() - ctx.mfaVerifiedAt.getTime() <= maxAgeSec * 1000) return { ok: true };
  const enrolled = (await mfaStatus(getPool(), ctx.user.id)).enrolled;
  const code = enrolled ? "MFA_REQUIRED" : "MFA_ENROLL_REQUIRED";
  await auditBestEffort({
    action: "mfa.required",
    entity: "permission",
    entityId: opts.action ?? null,
    storeUuid: ctx.storeUuid,
    actorId: ctx.user.id,
    reason: enrolled ? "Verifikasi MFA tidak segar" : "MFA belum terdaftar",
  });
  const what = opts.label ? ` untuk ${opts.label}` : "";
  const msg = enrolled
    ? `Aksi ini butuh verifikasi dua langkah${what}. Buka /masuk/mfa, masukkan kode, lalu ulangi.`
    : `Aksi ini butuh verifikasi dua langkah${what}. Daftarkan MFA di /masuk/mfa lebih dulu.`;
  return { ok: false, response: errorJson(403, code, msg, { "X-Auth-Step-Up": "mfa" }) };
}

export type MfaConfirm = { ok: true } | { ok: false; retryAfter: number | null };

/**
 * Bukti MFA baru untuk sesi ini (kode TOTP atau kode cadangan sekali pakai): menyegarkan mfa_verified_at.
 * Kegagalan dibatasi lajunya per pengguna. Panggil di dalam transaksi; test/live saja.
 */
export async function confirmMfaCode(q: Queryable, ctx: AuthContext, code: string, now: Date = new Date()): Promise<MfaConfirm> {
  const bucket = `mfa:${ctx.user.id}`;
  // Tebakan serentak antre per pengguna, supaya ambang dibaca sesudah kegagalan sebelumnya tercatat.
  await q.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [bucket]);
  const wait = await retryAfterSec(q, [bucket], now);
  if (wait > 0) return { ok: false, retryAfter: wait };
  const trimmed = code.trim();
  const proof = /^\d{6}$/.test(trimmed) ? ({ kind: "totp", code: trimmed } as const) : ({ kind: "recovery", code: trimmed } as const);
  const event = { entity: "session", entityId: ctx.sessionId, storeUuid: ctx.storeUuid, actorId: ctx.user.id };
  if (!(await verifyMfa(q, getEnv().mfaKey, ctx.user.id, proof, now.getTime()))) {
    await recordFailure(q, bucket, MFA_POLICY, now);
    await audit(q, { ...event, action: "mfa.verify_failed", reason: "Kode tidak valid" });
    return { ok: false, retryAfter: null };
  }
  await markMfaVerified(q, ctx.sessionId!, now);
  await audit(q, { ...event, action: "mfa.verify", after: { method: proof.kind } });
  await clearBucket(q, bucket);
  return { ok: true };
}

export interface StoreInfo {
  uuid: string;
  code: string;
  name: string;
}

export type StoreAccess = { ok: true; store: StoreInfo; grants: StoreGrants } | { ok: false; response: Response };

/** Daftar toko yang boleh diakses pengguna sesi (kode dan nama). */
export async function listUserStores(ctx: AuthContext): Promise<{ id: string; name: string }[]> {
  if (!ctx.storeUuid) return [{ id: ctx.storeId, name: simStoreFor(getEnv().mode).name }];
  const access = await loadAccess(getPool(), ctx.user.id);
  const seen = new Map<string, { id: string; name: string }>();
  for (const a of access) if (!seen.has(a.code)) seen.set(a.code, { id: a.code, name: a.name });
  return [...seen.values()];
}

/**
 * Pastikan pengguna punya grant pada toko `storeCode` (dibaca dari access_grants, bukan dari klien).
 * Dipakai endpoint ganti toko; penolakan dicatat dan tidak membedakan toko yang ada dan yang tidak.
 */
export async function requireStoreAccess(ctx: AuthContext, storeCode: string): Promise<StoreAccess> {
  const deny = async (): Promise<StoreAccess> => {
    await auditBestEffort({
      action: "access.denied",
      entity: "store",
      entityId: storeCode.slice(0, 80),
      storeUuid: ctx.storeUuid,
      actorId: ctx.storeUuid ? ctx.user.id : null,
      reason: "Tidak ada grant untuk toko yang diminta",
    });
    return { ok: false, response: errorJson(403, "FORBIDDEN_STORE", "Anda tidak memiliki akses ke toko ini.") };
  };
  if (!ctx.storeUuid) {
    return storeCode === ctx.storeId ? { ok: true, store: { uuid: "", code: ctx.storeId, name: simStoreFor(getEnv().mode).name }, grants: UNRESTRICTED } : deny();
  }
  const pool = getPool();
  const access = await loadAccess(pool, ctx.user.id);
  const row = access.find((a) => a.code === storeCode);
  if (!row) return deny();
  const grants = await buildStoreGrants(pool, ctx.user.id, row.storeUuid, access);
  return grants ? { ok: true, store: { uuid: row.storeUuid, code: row.code, name: row.name }, grants } : deny();
}
