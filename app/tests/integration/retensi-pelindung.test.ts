// KEAMANAN M1: pelindung append-only membaca peran yang berlaku (migrasi 0960), bukan bendera set_config sesi.
// Sesi biasa tidak bisa menghapus audit_log, message_events, message_attempts; hanya fungsi pembersih (SECURITY DEFINER milik
// ng_purge_owner) yang bisa, dan hanya peran dengan ng_purge_runner yang boleh memanggilnya. consent_log dan message_blocks
// tidak bisa dihapus oleh siapa pun.
import { randomBytes } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RETENTION_SPECS } from "@/domain/retention";
import { closePool } from "@/server/db/pool";
import { runPgRetention } from "@/server/privacy/retention";
import { cloneSeeded, type ScalevCtx } from "./scalev-helpers";

let sc: ScalevCtx;
let pool: Pool;
let storeA: string;
const role = `ng_t_${process.pid}_${randomBytes(2).toString("hex")}`;
const NOW = new Date("2027-06-01T00:00:00Z");
const old = new Date("2020-01-01T00:00:00Z");
const n = async (sql: string, args: unknown[] = []): Promise<number> => Number(((await pool.query(sql, args)).rows[0] as { n: string }).n);

/** Jalankan fn sebagai `role` biasa (SET SESSION AUTHORIZATION: SET ROLE ke peran lain diperiksa terhadap peran ini, bukan superuser). */
async function asApp<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query(`set session authorization ${role}`);
    return await fn(c);
  } finally {
    await c.query("rollback").catch(() => undefined);
    await c.query("reset session authorization").catch(() => undefined);
    c.release();
  }
}

beforeAll(async () => {
  sc = await cloneSeeded();
  // Mekanisme pelindung diuji lewat peran buatan dan SET SESSION AUTHORIZATION: butuh superuser.
  pool = sc.admin;
  storeA = sc.demo.storeUuid;
  await pool.query(`create role ${role} nologin nosuperuser nocreaterole`);
  await pool.query(`grant usage on schema public to ${role}`);
  await pool.query(`grant select, insert, update, delete on audit_log, message_events, message_attempts, messages, consent_log, message_blocks, stage_history to ${role}`);
});
afterAll(async () => {
  await pool.query(`drop owned by ${role}`).catch(() => undefined);
  await pool.query(`drop role if exists ${role}`).catch(() => undefined);
  await closePool();
  await sc.drop();
});

/** Satu pesan akhir (sampai) lengkap dengan percobaan dan bukti, supaya DELETE pada tabel append-only benar-benar mengenai baris. */
async function mkMessage(): Promise<string> {
  const k = `pl-${randomBytes(3).toString("hex")}`;
  const c = (await pool.query("insert into contacts (store_id, external_id, display_name) values ($1, $2, 'Uji pelindung') returning id", [storeA, k])).rows[0] as { id: string };
  const m = (await pool.query(
    `insert into messages (store_id, source, source_ref, contact_id, dest_key, purpose, template_key, template_version, dedup_key, status, not_before, claimed_at)
     values ($1, 'flow', $2, $3, $2, 'info', 't', 1, $2, 'accepted', $4, null) returning id`,
    [storeA, k, c.id, old],
  )).rows[0] as { id: string };
  await pool.query("insert into message_attempts (message_id, n, outcome, at) values ($1, 1, 'accepted', $2)", [m.id, old]);
  const ev = (await pool.query("insert into message_events (store_id, message_id, event_key, kind, occurred_at, matched) values ($1, $2, $3, 'delivered', $4, true) returning id", [storeA, m.id, `ev-${k}`, old])).rows[0] as { id: string };
  await pool.query("update messages set status = 'delivered', evidence_event_id = $2 where id = $1", [m.id, ev.id]);
  // trigger updated_at menimpa nilai awal: matikan sebentar agar pesan tampak lama
  await pool.query("alter table messages disable trigger messages_updated");
  await pool.query("update messages set updated_at = $2 where id = $1", [m.id, old]);
  await pool.query("alter table messages enable trigger messages_updated");
  return m.id;
}

const mkAudit = (entity: string, id: string) => pool.query("insert into audit_log (entity, entity_id, action, at) values ($1, $2, 'uji', $3)", [entity, id, old]);

describe("pelindung retensi berbasis peran (0960)", () => {
  it("peran pembersih ada: ng_purge_owner tidak bisa login dan bukan superuser; runner hanya EXECUTE", async () => {
    const r = (await pool.query("select rolname, rolcanlogin, rolsuper, rolinherit from pg_roles where rolname in ('ng_purge_owner', 'ng_purge_runner') order by rolname")).rows;
    expect(r).toEqual([
      { rolname: "ng_purge_owner", rolcanlogin: false, rolsuper: false, rolinherit: false },
      { rolname: "ng_purge_runner", rolcanlogin: false, rolsuper: false, rolinherit: false },
    ]);
    const fn = (await pool.query("select p.proname, pg_get_userbyid(p.proowner) as owner, p.prosecdef, has_function_privilege('public', p.oid, 'execute') as pub from pg_proc p where p.proname in ('ng_purge_audit_log', 'ng_purge_messages', 'ng_scrub_stage_history_reason') order by 1")).rows;
    expect(fn).toHaveLength(3);
    for (const f of fn) expect(f).toMatchObject({ owner: "ng_purge_owner", prosecdef: true, pub: false });
  });

  it("sesi biasa yang menyalakan set_config tetap ditolak: DELETE audit_log, message_events, message_attempts; tidak ada bypass untuk UPDATE", async () => {
    await mkAudit("order", "pl-1");
    const msg = await mkMessage();
    await asApp(async (c) => {
      await c.query("begin");
      await c.query("select set_config('ng.retention_purge', 'on', true)");
      await c.query("select set_config('ng.privacy_scrub', 'on', true)");
      for (const sql of ["delete from audit_log where entity_id = 'pl-1'", "delete from message_events", "delete from message_attempts", "update audit_log set action = 'x' where entity_id = 'pl-1'", "update message_events set matched = false"]) {
        await c.query("savepoint s");
        await expect(c.query(sql)).rejects.toMatchObject({ code: "55000" });
        await c.query("rollback to savepoint s");
      }
      await c.query("rollback");
    });
    expect(await n("select count(*) as n from audit_log where entity_id = 'pl-1'")).toBe(1);
    expect(await n("select count(*) as n from message_events where message_id = $1", [msg])).toBe(1);
    expect(await n("select count(*) as n from message_attempts where message_id = $1", [msg])).toBe(1);
  });

  it("peran aplikasi tidak bisa mengambil peran pemilik pembersih (SET ROLE ditolak)", async () => {
    await asApp(async (c) => {
      await expect(c.query("set role ng_purge_owner")).rejects.toMatchObject({ code: "42501" });
      await expect(c.query("set role ng_purge_runner")).rejects.toMatchObject({ code: "42501" });
    });
  });

  it("tanpa keanggotaan ng_purge_runner fungsi pembersih tidak bisa dipanggil", async () => {
    await asApp(async (c) => {
      await expect(c.query("select ng_purge_audit_log($1, 10)", [new Date()])).rejects.toMatchObject({ code: "42501" });
      await expect(c.query("select ng_purge_messages($1, 10)", [new Date()])).rejects.toMatchObject({ code: "42501" });
      await expect(c.query("select ng_scrub_stage_history_reason($1, $2)", [storeA, storeA])).rejects.toMatchObject({ code: "42501" });
    });
  });

  it("anggota ng_purge_runner bisa memanggil fungsi, tetapi DELETE langsung dan consent_log/message_blocks tetap ditolak", async () => {
    await pool.query(`grant ng_purge_runner to ${role}`);
    await mkAudit("order", "pl-2");
    await mkAudit("privacy", "pl-2");
    await mkAudit("retention", "pl-2");
    // baris nyata di consent_log dan message_blocks, supaya penolakan berasal dari pelindung dan bukan dari tabel kosong
    const k = randomBytes(3).toString("hex");
    const ct = (await pool.query("insert into contacts (store_id, external_id, display_name) values ($1, $2, 'Uji izin') returning id", [storeA, `izin-${k}`])).rows[0] as { id: string };
    const idn = (await pool.query("insert into identities (contact_id, kind, namespace, lookup_hash, value_enc) values ($1, 'phone', 'wa', $2, 'x') returning id", [ct.id, `h-${k}`])).rows[0] as { id: string };
    await pool.query("insert into consent_log (identity_id, purpose, status, source, recorded_at) values ($1, 'marketing', 'revoked', 'uji', $2)", [idn.id, old]);
    await pool.query("insert into message_blocks (store_id, dest_key, source, evidence, blocked_at) values ($1, $2, 'stop', 'uji', $3)", [storeA, `blk-${k}`, old]);
    const blocksBefore = await n("select count(*) as n from message_blocks");
    const consentBefore = await n("select count(*) as n from consent_log");
    await asApp(async (c) => {
      const del = await c.query<{ n: string }>("select ng_purge_audit_log($1, 5000) as n", [new Date("2021-01-01T00:00:00Z")]);
      expect(Number(del.rows[0]!.n)).toBeGreaterThanOrEqual(1);
      await expect(c.query("delete from audit_log where entity_id = 'pl-2'")).rejects.toMatchObject({ code: "55000" });
      await expect(c.query("delete from consent_log")).rejects.toMatchObject({ code: "55000" });
      await expect(c.query("delete from message_blocks")).rejects.toMatchObject({ code: "55000" });
      await expect(c.query("select ng_purge_audit_log($1, 0)", [new Date()])).rejects.toMatchObject({ code: "22023" });
      await expect(c.query("select ng_purge_messages($1, 5001)", [new Date()])).rejects.toMatchObject({ code: "22023" });
    });
    // fungsi pesan: pesan akhir lama beserta bukti dan percobaannya terhapus lewat runner
    const oldMsg = await mkMessage();
    await asApp(async (c) => {
      const del = await c.query<{ n: string }>("select ng_purge_messages($1, 5000) as n", [new Date("2021-01-01T00:00:00Z")]);
      expect(Number(del.rows[0]!.n)).toBeGreaterThanOrEqual(1);
    });
    expect(await n("select count(*) as n from messages where id = $1", [oldMsg])).toBe(0);
    expect(await n("select count(*) as n from message_events where message_id = $1", [oldMsg])).toBe(0);
    expect(await n("select count(*) as n from message_attempts where message_id = $1", [oldMsg])).toBe(0);
    // entitas privacy dan retention dikecualikan fungsi, entitas lain terhapus
    const left = (await pool.query("select entity from audit_log where entity_id = 'pl-2' order by entity")).rows.map((r: { entity: string }) => r.entity);
    expect(left).toEqual(["privacy", "retention"]);
    expect(await n("select count(*) as n from message_blocks")).toBe(blocksBefore);
    expect(await n("select count(*) as n from consent_log")).toBe(consentBefore);
    await pool.query(`revoke ng_purge_runner from ${role}`);
  });

  it("pemilik pembersih sendiri tidak punya hak atas consent_log dan message_blocks", async () => {
    // (baris sudah ada dari tes sebelumnya, jadi penolakan datang dari hak akses)
    const c = await pool.connect();
    try {
      await c.query("set role ng_purge_owner");
      await expect(c.query("delete from consent_log")).rejects.toMatchObject({ code: "42501" });
      await expect(c.query("delete from message_blocks")).rejects.toMatchObject({ code: "42501" });
      await expect(c.query("update audit_log set action = 'x'")).rejects.toMatchObject({ code: "42501" });
    } finally {
      await c.query("reset role").catch(() => undefined);
      c.release();
    }
  });

  it("pembersih resmi (runPgRetention) tetap menghapus audit_log lama dan mengecualikan privacy/retention", async () => {
    await mkAudit("order", "pl-3");
    await mkAudit("privacy", "pl-3");
    const r = (await runPgRetention(sc.worker, { now: NOW, dryRun: false, only: ["audit_log"] }))!;
    expect(r.results[0]!.count).toBeGreaterThanOrEqual(1);
    const left = (await pool.query("select entity from audit_log where entity_id = 'pl-3'")).rows.map((x: { entity: string }) => x.entity);
    expect(left).toEqual(["privacy"]);
  });

  it("batas bawah masa simpan audit dan pesan dijaga domain, bukan fungsi SQL (catatan KEAMANAN: fungsi menerima cutoff apa pun)", () => {
    expect(RETENTION_SPECS.audit_log.min_days).toBeGreaterThanOrEqual(365);
    expect(RETENTION_SPECS.message_history.min_days).toBeGreaterThanOrEqual(30);
  });
});
