// Retensi data pribadi dan koreksi/hapus data pelanggan (A3) terhadap PostgreSQL: dry-run, idempotensi, bypass append-only
// hanya di transaksi pembersih, bukti opt-out dan angka keuangan utuh, isolasi toko, kunci putaran, job worker.
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { effectivePermissions } from "@/domain/permissions";
import { PROPOSED_RETENTION } from "@/domain/retention";
import type { AuthContext } from "@/server/auth";
import { UNRESTRICTED } from "@/server/auth-grants";
import { closePool } from "@/server/db/pool";
import { putRetention, postDataRequest, buildRetentionView } from "@/server/privacy/api";
import { requestDataChange, listDataRequests } from "@/server/privacy/erase";
import { RETENTION_SETTING_KEY, runPgRetention } from "@/server/privacy/retention";
import { phoneDestKey, encryptValue } from "@/server/woowa/identity";
import { scheduleOpsJobs } from "../../workers/ops";
import { useTestMode } from "./auth-helpers";
import { cloneSeeded, type ScalevCtx } from "./scalev-helpers";

let sc: ScalevCtx;
let pool: Pool;
let owner: AuthContext;
let storeA: string;
let storeB: string;
let seq = 0;
const rowsOf = async <T = Record<string, unknown>>(sql: string, args: unknown[] = []): Promise<T[]> => (await pool.query(sql, args)).rows as T[];
const n = async (sql: string, args: unknown[] = []): Promise<number> => Number((await rowsOf<{ n: string }>(sql, args))[0]!.n);

const NOW = new Date("2027-06-01T00:00:00Z");
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000);
const reason = "permintaan pelanggan lewat email";
/** Peran aplikasi ditolak hak akses; koneksi yang punya hak tetap ditolak pelindung. */
const ditolak = async (sql: string, args: unknown[] = []) => {
  await expect(pool.query(sql, args)).rejects.toMatchObject({ code: "42501" });
  await expect(sc.admin.query(sql, args)).rejects.toMatchObject({ code: "55000" });
};

beforeAll(async () => {
  sc = await cloneSeeded();
  pool = sc.pool;
  useTestMode(sc.url);
  storeA = sc.demo.storeUuid;
  storeB = sc.storeB.storeUuid;
  const ownerId = (await rowsOf<{ id: string }>("select id from users where login = 'owner@ngajigaes.test'"))[0]!.id;
  owner = { user: { id: ownerId, login: "owner", name: "owner", initials: "OW", role: "owner", roles: ["owner"] }, role: "owner", storeId: "store-demo", storeUuid: storeA, grants: UNRESTRICTED, permissions: effectivePermissions("owner", false), simulation: true, sessionId: null, mfaVerifiedAt: null };
});
afterAll(async () => {
  await closePool();
  await sc.drop();
});
beforeEach(async () => {
  await pool.query("delete from ops_settings where key = $1", [RETENTION_SETTING_KEY]);
});

async function mkContact(store = storeA, phone: string | null = null, createdDaysAgo = 0) {
  const t = ago(createdDaysAgo);
  const c = (await rowsOf<{ id: string }>("insert into contacts (store_id, external_id, display_name, first_seen, created_at, updated_at) values ($1, $2, $3, $4, $4, $4) returning id", [store, `ext-${++seq}-${process.pid}`, `Pelanggan Uji ${seq}`, t]))[0]!.id;
  let identity: string | null = null;
  if (phone) identity = (await rowsOf<{ id: string }>("insert into identities (contact_id, kind, namespace, lookup_hash, value_enc, verified_at, created_at) values ($1, 'phone', 'wa', $2, $3, $4, $4) returning id", [c, `h-${seq}-${phone}`, encryptValue(phone), t]))[0]!.id;
  // trigger updated_at menimpa nilai awal: paksa mundur lewat set_config tidak tersedia, jadi gunakan UPDATE langsung pada kolom bebas trigger
  await sc.admin.query("alter table contacts disable trigger contacts_updated");
  await pool.query("update contacts set updated_at = $2 where id = $1", [c, t]);
  await sc.admin.query("alter table contacts enable trigger contacts_updated");
  return { id: c, identity };
}
async function mkMessage(contactId: string, status: string, daysAgo: number, dest: string, store = storeA) {
  const k = `uji-${++seq}-${process.pid}`;
  const m = (await rowsOf<{ id: string }>(
    `insert into messages (store_id, source, source_ref, contact_id, dest_key, purpose, template_key, template_version, dedup_key, status, block_code, not_before, created_at, updated_at, claimed_at)
     values ($1, 'flow', $2, $3, $4, 'info', 't', 1, $2, $5, $6, $7, $7, $7, $8) returning id`,
    [store, k, contactId, dest, status === "queued" ? "queued" : "accepted", null, ago(daysAgo), null],
  ))[0]!.id;
  if (status === "queued") return m;
  await pool.query("insert into message_attempts (message_id, n, outcome, at) values ($1, 1, 'accepted', $2)", [m, ago(daysAgo)]);
  const ev = (await rowsOf<{ id: string }>("insert into message_events (store_id, message_id, event_key, kind, occurred_at, matched) values ($1, $2, $3, 'delivered', $4, true) returning id", [store, m, `ev-${k}`, ago(daysAgo)]))[0]!.id;
  if (status === "delivered") await pool.query("update messages set status = 'delivered', evidence_event_id = $2 where id = $1", [m, ev]);
  else await pool.query("update messages set status = $2, block_code = 'UJI' where id = $1", [m, status]);
  await sc.admin.query("alter table messages disable trigger messages_updated");
  await pool.query("update messages set updated_at = $2 where id = $1", [m, ago(daysAgo)]);
  await sc.admin.query("alter table messages enable trigger messages_updated");
  return m;
}

describe("retensi: kebijakan dan dry-run", () => {
  it("tanpa keputusan berlaku usulan; menyimpan nilai valid menjadi keputusan dengan audit; di bawah batas bawah 422", async () => {
    const v0 = await buildRetentionView(owner);
    expect(v0.decision).toBe("proposed");
    const bad = await putRetention(owner, new Request("http://x/api", { method: "PUT", body: JSON.stringify({ policy: { ...PROPOSED_RETENTION, audit_log: 30 } }) }));
    expect(bad.status).toBe(422);
    const ok = await putRetention(owner, new Request("http://x/api", { method: "PUT", body: JSON.stringify({ policy: { ...PROPOSED_RETENTION, job_history: 14 } }) }));
    expect(ok.status).toBe(200);
    const v1 = await buildRetentionView(owner);
    expect(v1.decision).toBe("decided");
    expect(v1.items.find((i) => i.kind === "job_history")!.days).toBe(14);
    expect(await n("select count(*) as n from audit_log where action = 'retention.policy'")).toBe(1);
  });
  it("dry-run menghitung dengan WHERE yang sama dan tidak menulis apa pun", async () => {
    await pool.query("insert into event_inbox (store_id, connection_id, source, external_event_id, kind, signature_valid, payload, payload_sha256, state, received_at) values ($1, $2, 'scalev', $3, 'order.created', true, '{\"a\":1}', 'x', 'applied', $4)", [storeA, sc.demo.connectionId, `dry-${process.pid}`, ago(100)]);
    const auditBefore = await n("select count(*) as n from audit_log where entity = 'retention'");
    const dry = (await runPgRetention(sc.worker, { now: NOW, dryRun: true, only: ["webhook_payload", "inbox_rows"] }))!;
    expect(dry.results.find((r) => r.kind === "webhook_payload")!.count).toBeGreaterThanOrEqual(1);
    expect(await n("select count(*) as n from event_inbox where external_event_id = $1 and payload <> '{\"redacted\":true}'::jsonb", [`dry-${process.pid}`])).toBe(1);
    const real = (await runPgRetention(sc.worker, { now: NOW, dryRun: false, only: ["webhook_payload"] }))!;
    expect(real.results[0]!.count).toBe(dry.results.find((r) => r.kind === "webhook_payload")!.count);
    expect(await n("select count(*) as n from audit_log where entity = 'retention'")).toBe(auditBefore + 2); // dry_run + purge
  });
});

describe("retensi: per jenis, idempoten", () => {
  it("event webhook: payload disamarkan, baris dan hash tetap; jalan kedua nol; lalu baris selesai dihapus", async () => {
    const ext = `wh-${process.pid}-${++seq}`;
    await pool.query("insert into event_inbox (store_id, connection_id, source, external_event_id, kind, signature_valid, payload, payload_sha256, state, received_at) values ($1, $2, 'scalev', $3, 'order.created', true, '{\"customer\":\"Budi\"}', 'sha-1', 'applied', $4)", [storeA, sc.demo.connectionId, ext, ago(40)]);
    const r1 = (await runPgRetention(sc.worker, { now: NOW, dryRun: false, only: ["webhook_payload"] }))!;
    expect(r1.results[0]!.count).toBeGreaterThanOrEqual(1);
    const row = (await rowsOf<{ payload: unknown; payload_sha256: string }>("select payload, payload_sha256 from event_inbox where external_event_id = $1", [ext]))[0]!;
    expect(row.payload).toEqual({ redacted: true });
    expect(row.payload_sha256).toBe("sha-1");
    expect((await runPgRetention(sc.worker, { now: NOW, dryRun: false, only: ["webhook_payload"] }))!.results[0]!.count).toBe(0);
    // event baru (belum lewat batas) tidak disentuh
    const fresh = `wh-fresh-${process.pid}-${++seq}`;
    await pool.query("insert into event_inbox (store_id, connection_id, source, external_event_id, kind, signature_valid, payload, payload_sha256, state, received_at) values ($1, $2, 'scalev', $3, 'order.created', true, '{\"customer\":\"Ani\"}', 'sha-2', 'applied', $4)", [storeA, sc.demo.connectionId, fresh, ago(5)]);
    await runPgRetention(sc.worker, { now: NOW, dryRun: false, only: ["webhook_payload", "inbox_rows"] });
    expect((await rowsOf<{ payload: unknown }>("select payload from event_inbox where external_event_id = $1", [fresh]))[0]!.payload).toEqual({ customer: "Ani" });
    // baris sangat lama (> 365 hari) dihapus; baris yang masih dirujuk change_outbox tetap
    const old = `wh-old-${process.pid}-${++seq}`;
    const kept = `wh-kept-${process.pid}-${++seq}`;
    for (const e of [old, kept]) await pool.query("insert into event_inbox (store_id, connection_id, source, external_event_id, kind, signature_valid, payload, payload_sha256, state, received_at) values ($1, $2, 'scalev', $3, 'order.created', true, '{}', 'sha', 'ignored', $4)", [storeA, sc.demo.connectionId, e, ago(400)]);
    const keptId = (await rowsOf<{ id: string }>("select id from event_inbox where external_event_id = $1", [kept]))[0]!.id;
    await pool.query("insert into change_outbox (store_id, event_id, revision, entity_kind, entity_id, committed_at) values ($1, $2, (select coalesce(max(revision), 0) + 1000 from change_outbox where store_id = $1), 'order', 'x', $3)", [storeA, keptId, ago(1)]);
    await runPgRetention(sc.worker, { now: NOW, dryRun: false, only: ["inbox_rows"] });
    expect(await n("select count(*) as n from event_inbox where external_event_id = $1", [old])).toBe(0);
    expect(await n("select count(*) as n from event_inbox where external_event_id = $1", [kept])).toBe(1);
  });

  it("riwayat pesan: pesan selesai, bukti dan percobaan dihapus; antre, baru dan STOP utuh; blokir dan izin tidak pernah dihapus", async () => {
    const c = await mkContact(storeA, "+6281200000001");
    const dest = phoneDestKey("+6281200000001");
    const oldDelivered = await mkMessage(c.id, "delivered", 500, dest);
    const oldFailed = await mkMessage(c.id, "failed", 500, dest);
    const recent = await mkMessage(c.id, "delivered", 10, dest);
    const queued = await mkMessage(c.id, "queued", 500, dest);
    const stopMsg = await mkMessage(c.id, "delivered", 500, dest);
    await pool.query("insert into message_events (store_id, message_id, event_key, kind, occurred_at, matched) values ($1, $2, $3, 'stop_keyword', $4, true)", [storeA, stopMsg, `stop-${stopMsg}`, ago(500)]);
    await pool.query("insert into message_blocks (store_id, dest_key, source, evidence, blocked_at) values ($1, $2, 'stop', 'uji', $3) on conflict do nothing", [storeA, dest, ago(500)]);
    await pool.query("insert into consent_log (identity_id, purpose, status, source, recorded_at) values ($1, 'marketing', 'revoked', 'uji', $2)", [c.identity, ago(500)]);
    const blocksBefore = await n("select count(*) as n from message_blocks");
    const consentBefore = await n("select count(*) as n from consent_log");

    // dry-run (WHERE di aplikasi) dan fungsi pembersih (WHERE di SQL) harus menghitung baris yang sama
    expect((await runPgRetention(sc.worker, { now: NOW, dryRun: true, only: ["message_history"] }))!.results[0]!.count).toBe(2);
    const r = (await runPgRetention(sc.worker, { now: NOW, dryRun: false, only: ["message_history"] }))!;
    expect(r.results[0]!.count).toBe(2);
    const left = (await rowsOf<{ id: string }>("select id from messages where contact_id = $1", [c.id])).map((x) => x.id).sort();
    expect(left).toEqual([recent, queued, stopMsg].sort());
    expect(await n("select count(*) as n from message_attempts where message_id = any($1::uuid[])", [[oldDelivered, oldFailed]])).toBe(0);
    expect(await n("select count(*) as n from message_events where message_id = any($1::uuid[])", [[oldDelivered, oldFailed]])).toBe(0);
    expect(await n("select count(*) as n from message_blocks")).toBe(blocksBefore);
    expect(await n("select count(*) as n from consent_log")).toBe(consentBefore);
    expect((await runPgRetention(sc.worker, { now: NOW, dryRun: false, only: ["message_history"] }))!.results[0]!.count).toBe(0);
  });

  it("riwayat pesan: jejak balasan masuk yang lama ikut terhapus, yang baru utuh", async () => {
    const c = await mkContact(storeA);
    for (const [ext, days] of [["balasan-lama", 500], ["balasan-baru", 10]] as const) await pool.query("insert into contact_replies (store_id, contact_id, external_id, received_at) values ($1, $2, $3, $4)", [storeA, c.id, ext, ago(days)]);
    expect((await runPgRetention(sc.worker, { now: NOW, dryRun: true, only: ["message_history"] }))!.results[0]!.count).toBe(1);
    expect((await runPgRetention(sc.worker, { now: NOW, dryRun: false, only: ["message_history"] }))!.results[0]!.count).toBe(1);
    expect((await rowsOf<{ external_id: string }>("select external_id from contact_replies where contact_id = $1", [c.id])).map((x) => x.external_id)).toEqual(["balasan-baru"]);
  });

  it("log audit: baris lama dihapus, retensi dan privasi dikecualikan; append-only tetap berlaku di luar pembersih", async () => {
    const mk = (entity: string, at: Date) => pool.query("insert into audit_log (entity, entity_id, action, at) values ($1, 'uji-audit', 'uji', $2)", [entity, at]);
    await mk("order", ago(800));
    await mk("retention", ago(800));
    await mk("privacy", ago(800));
    await mk("order", ago(10));
    const r = (await runPgRetention(sc.worker, { now: NOW, dryRun: false, only: ["audit_log"] }))!;
    expect(r.results[0]!.count).toBeGreaterThanOrEqual(1);
    expect((await rowsOf<{ entity: string; at: Date }>("select entity, at from audit_log where entity_id = 'uji-audit' order by at, entity")).map((x) => x.entity).sort()).toEqual(["order", "privacy", "retention"]);
    await ditolak("delete from audit_log where entity_id = 'uji-audit'");
    await ditolak("update audit_log set action = 'x' where entity_id = 'uji-audit'");
    // Pelindung membaca peran yang berlaku, bukan setelan sesi: bendera lama tidak berpengaruh sama sekali (migrasi 0960).
    await ditolak("delete from message_events");
    const c = await sc.admin.connect();
    try {
      await c.query("begin");
      await c.query("select set_config('ng.retention_purge', 'on', true)");
      await expect(c.query("delete from audit_log where entity_id = 'uji-audit'")).rejects.toMatchObject({ code: "55000" });
    } finally {
      await c.query("rollback");
      c.release();
    }
    const c2 = await sc.admin.connect();
    try {
      await c2.query("begin");
      await c2.query("select set_config('ng.retention_purge', 'on', true)");
      await expect(c2.query("update audit_log set action = 'x' where entity_id = 'uji-audit'")).rejects.toMatchObject({ code: "55000" });
    } finally {
      await c2.query("rollback");
      c2.release();
    }
  });

  it("nomor kontak tidak aktif disamarkan; kontak aktif dan hash pencarian tidak disentuh", async () => {
    const stale = await mkContact(storeA, "+6281200000002", 900);
    const active = await mkContact(storeA, "+6281200000003", 900);
    await pool.query("insert into orders (store_id, contact_id, external_id, ordered_at, goods_net, invoice_total, created_at) values ($1, $2, $3, $4, 1000, 1000, $4)", [storeA, active.id, `ord-act-${process.pid}-${++seq}`, ago(20)]);
    const young = await mkContact(storeA, "+6281200000004", 10);
    const r = (await runPgRetention(sc.worker, { now: NOW, dryRun: false, only: ["inactive_phone"] }))!;
    expect(r.results[0]!.count).toBeGreaterThanOrEqual(1);
    const val = async (id: string) => (await rowsOf<{ value_enc: string; lookup_hash: string; verified_at: Date | null }>("select value_enc, lookup_hash, verified_at from identities where id = $1", [id]))[0]!;
    expect((await val(stale.identity!)).value_enc).toBe("erased:v1");
    expect((await val(stale.identity!)).verified_at).toBeNull();
    expect((await val(stale.identity!)).lookup_hash).toContain("+6281200000002");
    expect((await val(active.identity!)).value_enc).not.toBe("erased:v1");
    expect((await val(young.identity!)).value_enc).not.toBe("erased:v1");
    expect((await runPgRetention(sc.worker, { now: NOW, dryRun: false, only: ["inactive_phone"] }))!.results[0]!.count).toBe(0);
  });

  it("riwayat pekerjaan dan alarm: selesai/mati dan alarm pulih lama dihapus; antre dan aktif utuh", async () => {
    await pool.query("insert into jobs (queue, kind, dedupe_key, state, finished_at, created_at) values ('outbox', 'uji', $1, 'done', $2, $2), ('outbox', 'uji', $3, 'queued', null, $2)", [`jh-done-${process.pid}`, ago(60), `jh-q-${process.pid}`]);
    await pool.query("insert into alert_state (alert_key, area, severity, title, detail, state, first_seen_at, last_seen_at, resolved_at) values ('meta:lama', 'meta', 'critical', 't', 'd', 'resolved', $1, $1, $1), ('meta:aktif', 'meta', 'critical', 't', 'd', 'firing', $1, $1, null) on conflict (alert_key) do nothing", [ago(400)]);
    await pool.query("insert into alert_events (alert_key, kind, area, severity, title, detail, channel, delivery, at) values ('meta:lama', 'fire', 'meta', 'critical', 't', 'd', 'recorder', 'recorded', $1)", [ago(400)]);
    await runPgRetention(sc.worker, { now: NOW, dryRun: false, only: ["job_history", "alert_history"] });
    expect(await n("select count(*) as n from jobs where dedupe_key = $1", [`jh-done-${process.pid}`])).toBe(0);
    expect(await n("select count(*) as n from jobs where dedupe_key = $1", [`jh-q-${process.pid}`])).toBe(1);
    expect(await n("select count(*) as n from alert_state where alert_key = 'meta:lama'")).toBe(0);
    expect(await n("select count(*) as n from alert_state where alert_key = 'meta:aktif'")).toBe(1);
    expect(await n("select count(*) as n from alert_events where alert_key = 'meta:lama'")).toBe(0);
  });

  it("putaran kedua yang bersamaan dilewati (kunci advisory) dan job harian terdaftar tepat satu per hari", async () => {
    const hold = await pool.connect();
    try {
      await hold.query("select pg_advisory_lock(hashtextextended('ngajigaes:retention', 0))");
      expect(await runPgRetention(sc.worker, { now: NOW, dryRun: true })).toBeNull();
    } finally {
      await hold.query("select pg_advisory_unlock(hashtextextended('ngajigaes:retention', 0))");
      hold.release();
    }
    await pool.query("delete from jobs where kind = 'ops.retention'");
    await scheduleOpsJobs(pool, NOW);
    await scheduleOpsJobs(pool, new Date(NOW.getTime() + 3_600_000));
    const jobs = await rowsOf<{ run_at: Date; dedupe_key: string }>("select run_at, dedupe_key from jobs where kind = 'ops.retention'");
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.dedupe_key).toBe("ops-retention:2027-06-01");
    expect(jobs[0]!.run_at.toISOString()).toBe("2027-06-01T20:00:00.000Z");
  });
});

describe("hapus dan koreksi data pelanggan", () => {
  async function seedCustomer(phone: string, opts: { optOut?: boolean } = {}) {
    const c = await mkContact(storeA, phone);
    await pool.query("insert into consent_log (identity_id, purpose, status, source, recorded_at) values ($1, 'marketing', $2, 'uji', now())", [c.identity, opts.optOut ? "revoked" : "granted"]);
    const ext = `ord-del-${process.pid}-${++seq}`;
    await pool.query("insert into orders (store_id, contact_id, external_id, ordered_at, payment_status, paid_at, goods_net, invoice_total, pay_ref) values ($1, $2, $3, now(), 'paid', now(), 150000, 155000, 'VA-12345')", [storeA, c.id, ext]);
    await pool.query("insert into tasks (store_id, contact_id, kind, title, note) values ($1, $2, 'follow_up', 'Telepon Budi', 'rumah di Jl. Mawar 5')", [storeA, c.id]);
    const deal = (await rowsOf<{ id: string }>("insert into deals (store_id, contact_id, stage, loss_reason, closed_at) values ($1, $2, 'hilang', 'pindah kota ke Bandung', now()) returning id", [storeA, c.id]))[0]!.id;
    await pool.query("insert into stage_history (store_id, deal_id, next_stage, reason) values ($1, $2, 'hilang', 'pelanggan marah, alamat Jl. Mawar')", [storeA, deal]);
    const dest = phoneDestKey(phone);
    const queued = await mkMessage(c.id, "queued", 0, dest);
    await pool.query("update messages set context = '{\"nama\":\"Budi\"}'::jsonb where id = $1", [queued]);
    await pool.query("insert into event_inbox (store_id, connection_id, source, external_event_id, kind, signature_valid, payload, payload_sha256, state) values ($1, $2, 'scalev', $3, 'order.created', true, $4::jsonb, 'x', 'applied')", [storeA, sc.demo.connectionId, `evt-${ext}`, JSON.stringify({ order_id: ext, customer_name: "Budi" })]);
    await pool.query("insert into contact_tags (store_id, contact_id, name) values ($1, $2, 'budi_bandung')", [storeA, c.id]);
    await pool.query("insert into contact_replies (store_id, contact_id, external_id, received_at) values ($1, $2, $3, now())", [storeA, c.id, `wamid-${ext}`]);
    return { ...c, ext, dest, queued, deal };
  }
  const post = (body: unknown) => postDataRequest(owner, new Request("http://x/api", { method: "POST", body: JSON.stringify(body) }));

  it("hapus: PII hilang, angka keuangan dan bukti izin tetap, pesan antre diblokir, tercatat dengan alasan, idempoten", async () => {
    const c = await seedCustomer("+6281300000001");
    const paidBefore = (await rowsOf("select goods_net::text, invoice_total::text, payment_status, paid_at from orders where external_id = $1", [c.ext]))[0];
    const consentBefore = await n("select count(*) as n from consent_log where identity_id = $1", [c.identity]);

    const res = (await requestDataChange(owner, { contact_id: c.id, kind: "erase", reason }));
    expect(res).toMatchObject({ ok: true, kind: "erase", already: false });
    expect(res.summary.consent_revoked).toBe(1);

    const contact = (await rowsOf<{ display_name: string; external_id: string | null; erased_at: Date | null }>("select display_name, external_id, erased_at from contacts where id = $1", [c.id]))[0]!;
    expect(contact).toMatchObject({ display_name: "Pelanggan dihapus", external_id: null });
    expect(contact.erased_at).not.toBeNull();
    expect((await rowsOf<{ value_enc: string; verified_at: Date | null }>("select value_enc, verified_at from identities where contact_id = $1", [c.id]))[0]).toMatchObject({ value_enc: "erased:v1", verified_at: null });
    expect((await rowsOf("select goods_net::text, invoice_total::text, payment_status, paid_at from orders where external_id = $1", [c.ext]))[0]).toEqual(paidBefore);
    expect((await rowsOf<{ pay_ref: string | null }>("select pay_ref from orders where external_id = $1", [c.ext]))[0]!.pay_ref).toBeNull();
    expect(await n("select count(*) as n from consent_log where identity_id = $1", [c.identity])).toBe(consentBefore + 1);
    expect((await rowsOf<{ status: string; source: string }>("select status, source from consent_log where identity_id = $1 order by recorded_at desc, id limit 1", [c.identity]))[0]).toMatchObject({ status: "revoked", source: "data_erasure" });
    expect((await rowsOf<{ note: string | null; title: string }>("select note, title from tasks where contact_id = $1", [c.id]))[0]).toEqual({ note: null, title: "Tugas pelanggan (data dihapus)" });
    expect((await rowsOf<{ loss_reason: string }>("select loss_reason from deals where id = $1", [c.deal]))[0]!.loss_reason).toBe("data dihapus");
    expect((await rowsOf<{ reason: string | null }>("select reason from stage_history where deal_id = $1", [c.deal]))[0]!.reason).toBeNull();
    expect((await rowsOf<{ status: string; context: unknown }>("select status, context from messages where id = $1", [c.queued]))[0]).toEqual({ status: "blocked", context: {} });
    expect((await rowsOf<{ payload: unknown }>("select payload from event_inbox where external_event_id = $1", [`evt-${c.ext}`]))[0]!.payload).toEqual({ redacted: true });

    // tag dan jejak balasan ikut hilang
    expect(await n("select count(*) as n from contact_tags where contact_id = $1", [c.id])).toBe(0);
    expect(await n("select count(*) as n from contact_replies where contact_id = $1", [c.id])).toBe(0);

    // audit dan permintaan: ada alasan, tanpa nilai data pribadi
    const au = (await rowsOf<{ reason: string; after_redacted: unknown }>("select reason, after_redacted from audit_log where action = 'privacy.erase' and entity_id = $1", [c.id]))[0]!;
    expect(au.reason).toBe(reason);
    expect(JSON.stringify(au)).not.toMatch(/Budi|Mawar|\+?62\d{8,}/);
    const reqs = await listDataRequests(owner);
    expect(reqs.find((r) => r.contact_id === c.id)).toMatchObject({ kind: "erase", reason, by: expect.any(String) });
    expect(JSON.stringify(reqs)).not.toMatch(/Budi|Mawar|\+?62\d{8,}/);

    // idempoten: tidak ada baris baru
    const again = await requestDataChange(owner, { contact_id: c.id, kind: "erase", reason });
    expect(again.already).toBe(true);
    expect(await n("select count(*) as n from data_subject_requests where contact_id = $1", [c.id])).toBe(1);
    expect(await n("select count(*) as n from consent_log where identity_id = $1", [c.identity])).toBe(consentBefore + 1);
  });

  it("kontak yang sudah opt-out: nomornya tetap diblokir lewat hash setelah dihapus", async () => {
    const phone = "+6281300000002";
    const c = await seedCustomer(phone, { optOut: true });
    await requestDataChange(owner, { contact_id: c.id, kind: "erase", reason });
    expect(await n("select count(*) as n from message_blocks where store_id = $1 and dest_key = $2", [storeA, phoneDestKey(phone)])).toBe(1);
    expect((await rowsOf<{ source: string }>("select source from message_blocks where store_id = $1 and dest_key = $2", [storeA, phoneDestKey(phone)]))[0]!.source).toBe("data_erasure");
  });

  it("koreksi mengganti nama dan tercatat; pada kontak yang sudah dihapus 409", async () => {
    const c = await mkContact(storeA, "+6281300000003");
    const ok = await post({ contact_id: c.id, kind: "correct", reason: "nama salah ketik saat checkout", display_name: "Budi Santoso" });
    expect(ok.status).toBe(200);
    expect((await rowsOf<{ display_name: string }>("select display_name from contacts where id = $1", [c.id]))[0]!.display_name).toBe("Budi Santoso");
    await requestDataChange(owner, { contact_id: c.id, kind: "erase", reason });
    const bad = await post({ contact_id: c.id, kind: "correct", reason: "nama salah ketik saat checkout", display_name: "Lain" });
    expect(bad.status).toBe(409);
  });

  it("alasan kurang dari 10 karakter 422 dan tidak ada yang berubah; kontak toko lain 404", async () => {
    const c = await mkContact(storeA, "+6281300000004");
    expect((await post({ contact_id: c.id, kind: "erase", reason: "singkat" })).status).toBe(422);
    expect((await rowsOf<{ erased_at: Date | null }>("select erased_at from contacts where id = $1", [c.id]))[0]!.erased_at).toBeNull();
    const other = await mkContact(storeB, "+6281300000005");
    expect((await post({ contact_id: other.id, kind: "erase", reason })).status).toBe(404);
    expect((await rowsOf<{ erased_at: Date | null }>("select erased_at from contacts where id = $1", [other.id]))[0]!.erased_at).toBeNull();
  });

  it("pelindung stage_history: UPDATE dan DELETE ditolak untuk sesi biasa, bendera privasi tidak berpengaruh", async () => {
    const c = await mkContact(storeA);
    const deal = (await rowsOf<{ id: string }>("insert into deals (store_id, contact_id) values ($1, $2) returning id", [storeA, c.id]))[0]!.id;
    await pool.query("insert into stage_history (store_id, deal_id, next_stage, reason) values ($1, $2, 'prospek', 'x')", [storeA, deal]);
    await ditolak("update stage_history set reason = null where deal_id = $1", [deal]);
    const t = await sc.admin.connect();
    try {
      await t.query("begin");
      await t.query("select set_config('ng.privacy_scrub', 'on', true)");
      await expect(t.query("update stage_history set next_stage = 'menang' where deal_id = $1", [deal])).rejects.toMatchObject({ code: "55000" });
      await t.query("rollback");
      await t.query("begin");
      await t.query("select set_config('ng.privacy_scrub', 'on', true)");
      await expect(t.query("update stage_history set reason = null where deal_id = $1", [deal])).rejects.toMatchObject({ code: "55000" });
    } finally {
      await t.query("rollback");
      t.release();
    }
    await ditolak("delete from stage_history where deal_id = $1", [deal]);
  });
});
