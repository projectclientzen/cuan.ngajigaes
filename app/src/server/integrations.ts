// Pengaturan > Integrasi: koneksi Scalev dan akun iklan Meta toko sesi, plus "Tarik ulang" order.
// Hanya REFERENSI rahasia yang disimpan; nilai rahasia tidak pernah diterima, dikembalikan atau dicatat.
// Referensi dibatasi ke env:SCALEV_* supaya rahasia lain di server (SESSION_SECRET dsb.) tidak bisa ditunjuk
// lalu terkirim sebagai kunci API, atau diperiksa ada/tidaknya.
import { z } from "zod";
import { wibDate } from "@/domain/metrics";
import type { IntegrasiStatus } from "@/types/integrasi";
import { audit } from "./audit";
import { errorJson, json, type AuthContext } from "./auth";
import { getPool } from "./db/pool";
import { maybeOne, rows, withTx, type Queryable } from "./db/tx";
import { enqueue } from "./db/jobs";
import { getEnv, type Env } from "./env";
import { loadMetaConfig } from "./meta/config";
import { registerAdAccount } from "./meta/accounts";
import { STORE_ID_RE } from "./scalev/read-client";
import { KUNCI_BERSAMA, kunciDipakaiTokoLain } from "./scalev/reconcile";
import { resolveSecret } from "./secrets";

export const MAX_SYNC_DAYS = 90;
const SCALEV_API_KEY_REF = "env:SCALEV_API_KEY";
const META_TOKEN_REF = "env:META_ACCESS_TOKEN";

const scalevRef = z
  .string()
  .trim()
  .regex(/^env:SCALEV_[A-Z0-9_]{1,57}$/, "Isi nama referensi seperti env:SCALEV_WEBHOOK_SIGNING_SECRET, bukan nilai rahasianya.");

export const scalevSchema = z.object({
  // Satu koneksi satu toko: daftar berkoma melewati pemeriksaan "ID toko sudah dipakai".
  store_id_scalev: z.string().trim().max(200).regex(STORE_ID_RE, "ID toko Scalev berupa angka atau store_xxx.").refine((v) => !v.includes(","), "Isi satu ID toko Scalev saja."),
  webhook_secret_ref: z.union([scalevRef, z.literal("").transform(() => null), z.null()]),
  api_key_ref: scalevRef.default(SCALEV_API_KEY_REF),
  enabled: z.boolean(),
}).strict();

export const metaAccountSchema = z.object({
  account_id: z.string().trim().regex(/^act_[0-9]{5,25}$/, "ID akun iklan berformat act_ diikuti angka."),
  enabled: z.boolean(),
}).strict();

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Tanggal berformat YYYY-MM-DD.").refine((v) => {
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}, "Tanggal tidak ada.");

export const syncSchema = z.object({ from: day, to: day }).strict();

const present = (ref: string | null): boolean => {
  try {
    return resolveSecret(ref) !== null;
  } catch {
    return false; // referensi lama dari SQL manual yang bentuknya salah
  }
};

const rowMode = (env: Pick<Env, "mode">): "live" | "simulation" => (env.mode === "live" ? "live" : "simulation");

const allowlist = (): string[] => (process.env.META_AD_ACCOUNT_IDS ?? "").split(",").map((s) => s.trim()).filter(Boolean);

interface ScalevRow {
  id: string;
  secret_ref: string | null;
  webhook_secret_ref: string | null;
  capabilities: Record<string, unknown>;
  enabled: boolean;
  status: string;
  last_success_at: Date | null;
}

/** Koneksi Scalev toko untuk mode berjalan; bila ada lebih dari satu (SQL lama), yang aktif dan tertua. */
const scalevRow = (q: Queryable, storeUuid: string, mode: string) =>
  maybeOne<ScalevRow>(
    q,
    `select id::text, secret_ref, webhook_secret_ref, capabilities, enabled, status, last_success_at
       from connections where store_id = $1 and provider = 'scalev' and mode = $2 order by enabled desc, created_at, id limit 1`,
    [storeUuid, mode],
  );

const needDb = () => errorJson(503, "DEMO_NO_DB", "Mode demo tidak menyimpan koneksi. Gunakan mode test atau live.");

export async function integrationStatus(ctx: AuthContext): Promise<Response> {
  const env = getEnv();
  const base: IntegrasiStatus = {
    available: false,
    mode: env.mode,
    connectors_enabled: env.connectorsEnabled,
    meta_sync_enabled: loadMetaConfig().syncEnabled,
    meta_token_present: present(META_TOKEN_REF),
    meta_graph_version_present: loadMetaConfig().graphVersion !== "",
    scalev: null,
    meta_accounts: [],
    sync: { busy: false, runs: [] },
  };
  if (!ctx.storeUuid) return json(base);
  const pool = getPool();
  const s = await scalevRow(pool, ctx.storeUuid, rowMode(env));
  const accounts = await rows<{ account_ext: string; name: string; enabled: boolean; status: string; access_error: string | null; last_complete_at: Date | null }>(
    pool,
    `select a.account_ext, a.name, a.enabled, a.status, a.access_error, a.last_complete_at from ad_accounts a
      where exists (select 1 from ad_store_links l where l.account_id = a.id and l.store_id = $1 and l.ends_on is null)
      order by a.account_ext`,
    [ctx.storeUuid],
  );
  const runs = s
    ? await rows<{ kind: string; status: string; started_at: Date; finished_at: Date | null; result: IntegrasiStatus["sync"]["runs"][number]["result"] }>(
        pool,
        "select kind, status, started_at, finished_at, result - 'rincian' as result from sync_runs where connection_id = $1 order by started_at desc limit 5",
        [s.id],
      )
    : [];
  const allowed = allowlist();
  return json({
    ...base,
    available: true,
    scalev: s && {
      store_id_scalev: typeof s.capabilities.store_id === "string" ? s.capabilities.store_id : "",
      webhook_secret_ref: s.webhook_secret_ref,
      webhook_secret_present: present(s.webhook_secret_ref),
      // Simulasi tidak menyimpan referensi kunci API (aturan database); tampilkan bawaannya.
      api_key_ref: s.secret_ref ?? SCALEV_API_KEY_REF,
      api_key_present: present(s.secret_ref ?? SCALEV_API_KEY_REF),
      enabled: s.enabled,
      status: s.status,
      last_success_at: s.last_success_at?.toISOString() ?? null,
    },
    meta_accounts: accounts.map((a) => ({
      account_id: `act_${a.account_ext}`,
      name: a.name,
      enabled: a.enabled,
      status: a.status,
      access_error: a.access_error,
      allowlisted: allowed.includes(a.account_ext),
      last_complete_at: a.last_complete_at?.toISOString() ?? null,
    })),
    sync: {
      busy: s ? await syncPending(pool, s.id) : false,
      runs: runs.map((r) => ({ ...r, started_at: r.started_at.toISOString(), finished_at: r.finished_at?.toISOString() ?? null })),
    },
  } satisfies IntegrasiStatus);
}

/** Ada job tarik order yang sedang antre atau jalan untuk koneksi ini (jadwal malam mendatang tidak dihitung). */
const syncPending = async (q: Queryable, connectionId: string): Promise<boolean> =>
  (await rows(
    q,
    "select 1 from jobs where queue = 'reconcile' and kind = 'orders.sync' and payload->>'connectionId' = $1 and (state = 'running' or (state = 'queued' and run_at <= now() + interval '1 minute')) limit 1",
    [connectionId],
  )).length > 0;

export async function saveScalevConnection(ctx: AuthContext, input: z.output<typeof scalevSchema>): Promise<Response> {
  if (!ctx.storeUuid) return needDb();
  const storeUuid = ctx.storeUuid;
  const mode = rowMode(getEnv());
  return withTx(async (tx) => {
    // Satu penulis pada satu waktu: aturan "tepat satu koneksi live ber-webhook" diperiksa lalu ditulis.
    await tx.query("select pg_advisory_xact_lock(hashtext('ng:integrasi:koneksi'))");
    const before = await scalevRow(tx, storeUuid, mode);
    const dupe = await rows(
      tx,
      "select 1 from connections where provider = 'scalev' and mode = $1 and capabilities->>'store_id' = $2 and store_id <> $3 limit 1",
      [mode, input.store_id_scalev, storeUuid],
    );
    if (dupe.length) return errorJson(409, "DUPLICATE_STORE_ID", "ID toko Scalev ini sudah dipakai koneksi toko lain.");
    if (mode === "live" && input.enabled && input.webhook_secret_ref) {
      const other = await rows(
        tx,
        "select 1 from connections where provider = 'scalev' and mode = 'live' and enabled and webhook_secret_ref is not null and store_id is not null and id is distinct from $1 limit 1",
        [before?.id ?? null],
      );
      if (other.length) {
        return errorJson(409, "WEBHOOK_CONNECTION_EXISTS", "Sudah ada koneksi live lain yang menerima webhook Scalev. Kosongkan referensi webhook atau matikan koneksi itu lebih dulu.");
      }
    }
    if (mode === "live" && input.enabled && (await kunciDipakaiTokoLain(tx, storeUuid, input.api_key_ref))) return errorJson(409, "SHARED_API_KEY", KUNCI_BERSAMA);
    // Database melarang referensi kunci API pada koneksi simulasi.
    const values = [mode === "live" ? input.api_key_ref : null, input.webhook_secret_ref, JSON.stringify({ store_id: input.store_id_scalev }), input.enabled];
    let id = before?.id ?? null;
    if (id) {
      await tx.query(
        "update connections set secret_ref = $2, webhook_secret_ref = $3, capabilities = capabilities || $4::jsonb, enabled = $5 where id = $1",
        [id, ...values],
      );
    } else {
      id = (await maybeOne<{ id: string }>(
        tx,
        `insert into connections (store_id, provider, mode, secret_ref, webhook_secret_ref, capabilities, enabled)
         values ($1, 'scalev', $2, $3, $4, $5::jsonb, $6) returning id::text`,
        [storeUuid, mode, ...values],
      ))!.id;
    }
    // Kunci audit tidak memakai kata "secret": audit() menyamarkan nilainya, padahal yang dicatat hanya nama referensi.
    await audit(tx, {
      action: before ? "connection.update" : "connection.create",
      entity: "connection",
      entityId: id,
      storeUuid,
      actorId: ctx.user.id,
      before: before && { store_id: before.capabilities.store_id ?? null, webhook_ref: before.webhook_secret_ref, api_ref: before.secret_ref, enabled: before.enabled },
      after: { store_id: input.store_id_scalev, webhook_ref: input.webhook_secret_ref, api_ref: values[0], enabled: input.enabled, mode },
    });
    return json({ ok: true });
  });
}

export async function saveMetaAccount(ctx: AuthContext, input: z.output<typeof metaAccountSchema>, now = new Date()): Promise<Response> {
  if (!ctx.storeUuid) return needDb();
  const storeUuid = ctx.storeUuid;
  const mode = rowMode(getEnv());
  const accountExt = input.account_id.slice(4);
  return withTx(async (tx) => {
    await tx.query("select pg_advisory_xact_lock(hashtext('ng:integrasi:koneksi'))");
    const before = await maybeOne<{ id: string; enabled: boolean; status: string }>(
      tx, "select id::text, enabled, status from ad_accounts where account_ext = $1", [accountExt]);
    if (before) {
      // Akun yang juga dipakai toko lain hanya boleh diubah oleh pengguna yang punya akses ke toko itu.
      const foreign = await rows(
        tx,
        `select 1 from ad_store_links l where l.account_id = $1 and l.ends_on is null and l.store_id <> $2
            and not exists (select 1 from access_grants g where g.store_id = l.store_id and g.user_id = $3 and 'owner' = any(g.roles)) limit 1`,
        [before.id, storeUuid, ctx.user.id],
      );
      if (foreign.length) return errorJson(409, "ACCOUNT_IN_OTHER_STORE", "Akun iklan ini terhubung ke toko yang tidak Anda kelola.");
    }
    let id = before?.id;
    if (!id) {
      // Satu koneksi Meta per mode: tokennya satu untuk semua akun.
      let conn = await maybeOne<{ id: string }>(
        tx,
        "select id::text from connections where provider = 'meta' and mode = $1 order by (store_id = $2) desc nulls last, created_at, id limit 1",
        [mode, storeUuid],
      );
      conn ??= (await maybeOne<{ id: string }>(
        tx,
        "insert into connections (store_id, provider, external_account, mode, secret_ref) values (null, 'meta', 'meta-ui', $1, $2) returning id::text",
        [mode, mode === "live" ? META_TOKEN_REF : null],
      ))!;
      // Nama dan zona waktu diperbarui oleh sinkron pertama dari Meta.
      id = await registerAdAccount(tx, {
        connectionId: conn.id,
        identity: { accountExt, name: `Akun iklan ${accountExt.slice(-4)}`, timezoneName: "Asia/Jakarta", currency: "IDR" },
        storeId: null,
        startsOn: wibDate(now),
      });
    }
    await tx.query(
      "update ad_accounts set enabled = $2, status = 'pending_validation', access_error = null where id = $1",
      [id, input.enabled],
    );
    await tx.query(
      `insert into ad_store_links (account_id, store_id, starts_on)
       select $1, $2, $3 where not exists (select 1 from ad_store_links where account_id = $1 and store_id = $2 and ends_on is null)
       on conflict (account_id, store_id, starts_on) do update set ends_on = null`,
      [id, storeUuid, wibDate(now)],
    );
    await audit(tx, {
      action: before ? "ad_account.update" : "ad_account.create",
      entity: "ad_account",
      entityId: id,
      storeUuid,
      actorId: ctx.user.id,
      before: before && { enabled: before.enabled, status: before.status },
      after: { account_id: input.account_id, enabled: input.enabled },
    });
    return json({ ok: true });
  });
}

/** Antrekan tarik ulang order (handler reconcile:orders.sync). Jenis 'backfill' tidak pernah membuat pesan pascapembelian. */
export async function requestOrderSync(ctx: AuthContext, input: z.output<typeof syncSchema>, now = new Date()): Promise<Response> {
  if (!ctx.storeUuid) return needDb();
  const storeUuid = ctx.storeUuid;
  const env = getEnv();
  if (input.to < input.from) return errorJson(422, "INVALID_RANGE", "Tanggal akhir harus sama atau sesudah tanggal awal.");
  if (input.to > wibDate(now)) return errorJson(422, "INVALID_RANGE", "Tanggal akhir tidak boleh di masa depan.");
  const days = (Date.parse(input.to) - Date.parse(input.from)) / 86_400_000 + 1;
  if (days > MAX_SYNC_DAYS) return errorJson(422, "RANGE_TOO_LONG", `Rentang paling panjang ${MAX_SYNC_DAYS} hari.`);
  return withTx(async (tx) => {
    await tx.query("select pg_advisory_xact_lock(hashtext('ng:integrasi:koneksi'))");
    const conn = await scalevRow(tx, storeUuid, rowMode(env));
    if (!conn || !conn.enabled) return errorJson(409, "NO_CONNECTION", "Simpan dan aktifkan koneksi Scalev lebih dulu.");
    if (env.mode === "live") {
      if (!env.connectorsEnabled) return errorJson(409, "CONNECTOR_DISABLED", "CONNECTORS_ENABLED di server masih mati.");
      if (!present(conn.secret_ref)) return errorJson(409, "SECRET_MISSING", "Kunci API Scalev belum ada di server.");
      if (await kunciDipakaiTokoLain(tx, storeUuid, conn.secret_ref, conn.id)) return errorJson(409, "SHARED_API_KEY", KUNCI_BERSAMA);
    }
    if (await syncPending(tx, conn.id)) return errorJson(409, "SYNC_BUSY", "Tarik order untuk toko ini masih berjalan.");
    const job = await enqueue(tx, {
      queue: "reconcile",
      kind: "orders.sync",
      storeId: storeUuid,
      payload: { connectionId: conn.id, kind: "backfill", from: `${input.from}T00:00:00+07:00`, to: `${input.to}T23:59:59.999+07:00` },
      maxAttempts: 3,
    });
    await audit(tx, {
      action: "orders.sync.request",
      entity: "connection",
      entityId: conn.id,
      storeUuid,
      actorId: ctx.user.id,
      after: { from: input.from, to: input.to, job_id: job.id },
    });
    return json({ ok: true }, { status: 202 });
  });
}
