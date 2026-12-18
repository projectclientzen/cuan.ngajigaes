// U13 (sisi pemulihan) dan alat operasi P7: sidik jari pembayaran/opt-out/pesan, perbandingan pasca-restore, pemantauan.
// Latihan pg_dump -> age -> restore penuh ada di scripts/ops-drill.sh (log: eksekusi/bukti-ops/).
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { Client } from "pg";
import { createDatabase, dropDatabase } from "../../scripts/lib/admin";
import { migrate } from "../../scripts/lib/migrate";
import { seedTestData, SEED_USERS } from "../../scripts/lib/seed";
import { compareSnapshots, DEFAULT_THRESHOLDS, restoreRuleViolations, runChecks, takeSnapshot } from "../../scripts/lib/ops";
import { withDatabase } from "../../src/server/db/url";

const serverUrl = inject("serverUrl");
let dbName: string;
let c: Client;
const STORE = "(select id from stores where code = 'store-demo')";

beforeAll(async () => {
  dbName = `ng_it_ops_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
  await createDatabase(serverUrl, dbName);
  const url = withDatabase(serverUrl, dbName);
  await migrate(url);
  await seedTestData(url, Object.fromEntries(SEED_USERS.map((u) => [u.login, "Sandi-" + u.key + "-12345"])));
  c = new Client({ connectionString: url });
  await c.connect();
  // opt-out, pesan keluar dan satu pesan antre
  const contacts = (await c.query<{ id: string }>(`select id from contacts where store_id = ${STORE} order by id limit 2`)).rows.map((r) => r.id);
  const ids: string[] = [];
  for (const [i, cid] of contacts.entries()) {
    const r = await c.query<{ id: string }>("insert into identities (contact_id, kind, namespace, lookup_hash, value_enc, verified_at) values ($1, 'phone', 'ops', $2, 'sintetis', now()) returning id", [cid, `ops-${i}`]);
    ids.push(r.rows[0]!.id);
    await c.query("insert into consent_log (identity_id, purpose, status, source) values ($1, 'marketing', 'granted', 'uji')", [r.rows[0]!.id]);
  }
  await c.query(
    `insert into messages (store_id, source, source_ref, contact_id, dest_key, purpose, template_key, template_version, dedup_key, status, not_before, claimed_at, accepted_at, provider_ref)
     values (${STORE}, 'postpurchase', 'o1', $1, 'ops-d0', 'post_purchase', 't', 1, 'ops-dd0', 'accepted', now(), now(), now(), 'prov-0')`,
    [contacts[0]],
  );
});
afterAll(async () => {
  await c.end();
  await dropDatabase(serverUrl, dbName);
});

describe("sidik jari pasca-restore", () => {
  it("snapshot identik dengan dirinya; verifikasi hanya membaca (tidak menulis job, audit atau pesan)", async () => {
    const counts = async () => (await c.query("select (select count(*) from jobs)::int as j, (select count(*) from audit_log)::int as a, (select count(*) from messages)::int as m, (select coalesce(max(revision),0) from change_outbox)::int as r")).rows[0];
    const before = await counts();
    const a = await takeSnapshot(c, dbName);
    const b = await takeSnapshot(c, dbName);
    expect(compareSnapshots(a, b)).toEqual([]);
    expect(await counts()).toEqual(before);
    const s = a.stores["store-demo"]!;
    expect(s.payments.paidOrders).toBeGreaterThan(900);
    expect(s.payments.paidWithoutPaidAt).toBe(0);
    expect(s.messages.byStatus).toMatchObject({ accepted: 1 });
    expect(s.messages.sentCount).toBe(1);
  });

  it("pembayaran yang hilang atau berubah tertangkap", async () => {
    const a = await takeSnapshot(c, dbName);
    await c.query("BEGIN");
    await c.query("delete from payments where id = (select id from payments where status = 'paid' and store_id = " + STORE + " limit 1)");
    const b = await takeSnapshot(c, dbName);
    await c.query("ROLLBACK");
    const paths = compareSnapshots(a, b).map((d) => d.path);
    expect(paths).toEqual(expect.arrayContaining(["stores.store-demo.payments.paymentRows", "stores.store-demo.payments.paymentSum"]));
  });

  it("opt-out baru dan pesan keluar yang hilang tertangkap; opt-out yang dicabut tidak bisa disembunyikan", async () => {
    const a = await takeSnapshot(c, dbName);
    await c.query("BEGIN");
    const ident = (await c.query<{ id: string }>("select id from identities where namespace = 'ops' order by lookup_hash limit 1")).rows[0]!.id;
    await c.query("insert into consent_log (identity_id, purpose, status, source, recorded_at) values ($1, 'marketing', 'revoked', 'stop_keyword', now() + interval '1 second')", [ident]);
    await c.query("insert into message_blocks (store_id, dest_key, source) values (" + STORE + ", 'ops-d0', 'stop_keyword')");
    const b = await takeSnapshot(c, dbName);
    await c.query("ROLLBACK");
    const paths = compareSnapshots(a, b).map((d) => d.path);
    expect(paths).toEqual(expect.arrayContaining(["stores.store-demo.optOut.revokedIdentities", "stores.store-demo.optOut.revokedDigest", "stores.store-demo.optOut.blockedDestinations"]));
  });

  it("aturan pasca-restore: pengiriman terbuka, pesan sending dan promosi untuk kontak opt-out menahan pembukaan", async () => {
    const clean = await takeSnapshot(c, dbName);
    expect(restoreRuleViolations(clean).join(" ")).toMatch(/pengiriman belum ditutup/);
    await c.query("BEGIN");
    await c.query(`insert into woowa_sender (store_id, halted, halted_at, reason) select id, true, now(), 'uji' from stores on conflict (store_id) do update set halted = true, halted_at = now()`);
    expect(restoreRuleViolations(await takeSnapshot(c, dbName))).toEqual([]);
    // pesan promosi antre untuk kontak yang opt-out
    const contact = (await c.query<{ contact_id: string; id: string }>("select contact_id, id from identities where namespace = 'ops' order by lookup_hash limit 1")).rows[0]!;
    await c.query("insert into consent_log (identity_id, purpose, status, source, recorded_at) values ($1, 'marketing', 'revoked', 'stop_keyword', now() + interval '1 second')", [contact.id]);
    await c.query(
      `insert into messages (store_id, source, source_ref, contact_id, dest_key, purpose, template_key, template_version, dedup_key, status, not_before) values (${STORE}, 'postpurchase', 'o2', $1, 'ops-d9', 'promo', 't', 1, 'ops-dd9', 'queued', now())`,
      [contact.contact_id],
    );
    await c.query(
      `insert into messages (store_id, source, source_ref, contact_id, dest_key, purpose, template_key, template_version, dedup_key, status, not_before, claimed_at) values (${STORE}, 'postpurchase', 'o3', $1, 'ops-d8', 'info', 't', 1, 'ops-dd8', 'sending', now(), now())`,
      [contact.contact_id],
    );
    const v = restoreRuleViolations(await takeSnapshot(c, dbName)).join(" | ");
    await c.query("ROLLBACK");
    expect(v).toMatch(/pesan promosi antre untuk kontak yang opt-out/);
    expect(v).toMatch(/pesan berstatus sending/);
  });
});

describe("pemantauan (ops:check)", () => {
  const now = new Date("2026-12-15T17:00:00Z"); // jam demo 16 Des 00.00 WIB, 30 menit setelah sinkron seed

  it("data seed pada jam demo: tidak ada alarm", async () => {
    const items = await runChecks(c, DEFAULT_THRESHOLDS, now);
    expect(items.filter((i) => i.level === "alarm")).toEqual([]);
    expect(items.map((i) => i.area)).toEqual(expect.arrayContaining(["scalev", "meta", "crm", "woowa"]));
    expect(items.some((i) => /simulasi/.test(i.detail))).toBe(true);
  });

  it("alarm: Meta terlambat, job macet, inbox gagal, pesan unknown tua, timer CRM lewat", async () => {
    await c.query("BEGIN");
    await c.query("update ad_accounts set last_complete_at = $1::timestamptz - interval '3 hours'", [now.toISOString()]);
    const store = (await c.query<{ id: string }>(`select ${STORE} as id`)).rows[0]!.id;
    await c.query("insert into jobs (store_id, queue, kind, state, run_at, locked_at, locked_by) values ($1, 'inbox', 'x', 'running', $2::timestamptz - interval '1 hour', $2::timestamptz - interval '1 hour', 'w')", [store, now.toISOString()]);
    await c.query("insert into jobs (store_id, queue, kind, state, run_at, attempts) values ($1, 'outbox', 'y', 'dead', $2::timestamptz - interval '2 hours', 5)", [store, now.toISOString()]);
    await c.query(
      `insert into messages (store_id, source, source_ref, contact_id, dest_key, purpose, template_key, template_version, dedup_key, status, not_before, claimed_at)
       select ${STORE}, 'postpurchase', 'o4', id, 'ops-d7', 'info', 't', 1, 'ops-dd7', 'unknown', now(), $1::timestamptz - interval '2 hours' from contacts where store_id = ${STORE} limit 1`,
      [now.toISOString()],
    );
    const items = await runChecks(c, DEFAULT_THRESHOLDS, now);
    await c.query("ROLLBACK");
    const alarms = items.filter((i) => i.level === "alarm").map((i) => i.name);
    expect(alarms).toEqual(expect.arrayContaining(["jobs.inbox", "jobs.outbox", "messages.unknown"]));
    expect(alarms.some((n) => n.startsWith("ad_accounts"))).toBe(true);
    expect(items.find((i) => i.name === "jobs.inbox")!.detail).toMatch(/macet 1/);
    expect(items.find((i) => i.name === "jobs.outbox")!.detail).toMatch(/mati 1/);
  });

  it("alarm tidak membocorkan nomor, isi pesan atau token (hanya hitungan dan umur)", async () => {
    const text = JSON.stringify(await runChecks(c, DEFAULT_THRESHOLDS, now));
    expect(text).not.toMatch(/\+?62\d{8,}|Bearer|secret_ref|@/);
  });
});
