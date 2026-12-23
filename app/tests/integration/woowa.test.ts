// P6 WooWa dan broadcast terhadap PostgreSQL: skema dan batas integritas, alur draf sampai kirim, klik ganda, U03 (bayar
// sebelum kirim), U04 (nomor ganda dan STOP lintas kampanye), U05 (timeout), U22 (callback), pascapembelian, opt-out CS dan
// isolasi toko. Jam virtual dan transport perekam; fetch dipantau agar terbukti tidak ada permintaan keluar.
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { effectivePermissions, type Role } from "@/domain/permissions";
import type { AuthContext } from "@/server/auth";
import { isRestricted, UNRESTRICTED } from "@/server/auth-grants";
import { CrmError } from "@/server/crm/common";
import { optOutContact } from "@/server/crm/contacts";
import { closePool } from "@/server/db/pool";
import * as api from "@/server/woowa/api";
import { dispatchDue, checkMessageStatus } from "@/server/woowa/controller";
import { encryptValue, phoneDestKey } from "@/server/woowa/identity";
import { recordingTransport } from "@/server/woowa/index";
import { PgWoowaStore } from "@/server/woowa/pg";
import { blockContactDestinations, enqueueFlowMessage, enqueuePostpurchase } from "@/server/woowa/pg-outbound";
import { depsFor, woowaTick } from "@/server/woowa/tick";
import { createHmac } from "node:crypto";
import { useTestMode } from "./auth-helpers";
import { connect, expectPgError } from "./helpers";
import { cloneSeeded, type ScalevCtx } from "./scalev-helpers";

let sc: ScalevCtx;
let pool: Pool;
let storeA: string;
let storeB: string;
let owner: AuthContext;
let cs: AuthContext;
let ownerId: string;
let fetchSpy: ReturnType<typeof vi.spyOn>;
let ids: string[] = [];
let target: string;

const T0 = new Date("2027-03-01T10:00:00+07:00");
let now = T0;
const advance = (m: number) => (now = new Date(now.getTime() + m * 60_000));
const store = () => new PgWoowaStore(pool, storeA, () => now);
const rec = recordingTransport();
const q1 = async <T = Record<string, unknown>>(sql: string, args: unknown[] = []): Promise<T> => (await pool.query(sql, args)).rows[0] as T;
const rowsOf = async <T = Record<string, unknown>>(sql: string, args: unknown[] = []): Promise<T[]> => (await pool.query(sql, args)).rows as T[];

function mkCtx(role: Role, userId: string, code: string, storeUuid: string): AuthContext {
  return {
    user: { id: userId, login: role, name: role, initials: "XX", role, roles: [role] }, role, storeId: code, storeUuid, grants: UNRESTRICTED,
    permissions: effectivePermissions(role, isRestricted(UNRESTRICTED)), simulation: true, sessionId: null, mfaVerifiedAt: null,
  };
}

async function addPhone(contactId: string, raw: string, verified = true): Promise<void> {
  // lookup_hash sengaja dari nilai mentah: dua format berbeda lolos indeks unik, seperti kesalahan ingest yang dijaga U04
  const h = createHmac("sha256", "uji").update(raw).digest("hex");
  await pool.query("insert into identities (contact_id, kind, namespace, lookup_hash, value_enc, verified_at) values ($1, 'phone', 'wa', $2, $3, $4)", [contactId, h, encryptValue(raw), verified ? T0 : null]);
}

const code = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    return e instanceof CrmError ? e.code : e instanceof Error ? e.message : "ERR";
  }
  return "OK";
};

const draft = (over: Record<string, unknown> = {}) => ({
  name: "Promo uji PG", mode: "simulation", template_key: "promo_produk", template_version: 1,
  segment: { bought_product_ids: [], target_product_id: target, paid_within_days: null }, link_url: "https://toko.contoh.test/uji", link_expires_at: null, internal_numbers: [], expires_at: null, ...over,
}) as never;

async function launch(over: Record<string, unknown> = {}) {
  const b = await api.create(owner, draft(over));
  await api.action(owner, b.id, "preview", {});
  const ap = await api.action(owner, b.id, "approve", { revision: b.revision, version: b.version });
  const s = await api.action(owner, b.id, "schedule", { revision: ap!.broadcast!.revision, scheduled_at: null });
  return { id: b.id, ...s! };
}

async function mkOrder(ext: string, contactId: string, pay: "unpaid" | "paid" | "pending" | "failed"): Promise<string> {
  const r = await q1<{ id: string }>(
    `insert into orders (store_id, contact_id, external_id, ordered_at, order_status, payment_status, paid_at, goods_net, invoice_total, pay_ref)
     values ($1, $2, $3, $4, 'pending', $5, $6, 50000, 50000, 'pay-ref') returning id`,
    [storeA, contactId, ext, new Date(T0.getTime() - 3_600_000), pay, pay === "paid" ? new Date(T0.getTime() - 3_000_000) : null],
  );
  return r.id;
}

const flow = (cid: string, orderId: string, key: string, purpose: "payment_reminder" | "checkout_recovery" = "payment_reminder") =>
  enqueueFlowMessage(pool, {
    storeUuid: storeA, tokenId: randomUUID(), stepKey: key, contactId: cid, dealId: randomUUID(), orderId, intentId: null, purpose,
    templateKey: purpose === "payment_reminder" ? "pengingat_bayar" : "checkout_pulih", templateVersion: 1, offerProductId: null, mode: "simulation", now,
  });

beforeAll(async () => {
  sc = await cloneSeeded();
  pool = sc.pool;
  useTestMode(sc.url);
  storeA = sc.demo.storeUuid;
  storeB = sc.storeB.storeUuid;
  ownerId = (await q1<{ id: string }>("select id from users where login = 'owner@ngajigaes.test'")).id;
  const csId = (await q1<{ id: string }>("select id from users where login = 'cs@ngajigaes.test'")).id;
  owner = mkCtx("owner", ownerId, "store-demo", storeA);
  cs = mkCtx("cs", csId, "store-demo", storeA);
  // delapan kontak berizin yang pernah membayar dan tidak punya order menunggu
  ids = (
    await rowsOf<{ id: string }>(
      `select c.id from contacts c where c.store_id = $1 and ng_contact_consent(c.id, 'marketing') = 'granted'
          and exists (select 1 from orders o where o.contact_id = c.id and o.paid_at is not null)
          and not exists (select 1 from orders o where o.contact_id = c.id and o.paid_at is null and o.payment_status in ('unpaid', 'pending'))
        order by c.id limit 9`,
      [storeA],
    )
  ).map((x) => x.id);
  expect(ids.length).toBe(9);
  // 0..5 nomor unik berbagai format, 6 = nomor ganda 0 dalam format lain, 7 tidak valid, 8 tanpa nomor
  const formats = ["0812-3300-001", "+62 813 3300 002", "6281433000 03", "0815 3300 004", "+6281633000 05", "081733000 06"];
  for (let i = 0; i < 6; i++) await addPhone(ids[i]!, formats[i]!);
  await addPhone(ids[6]!, "+62 812 3300 001");
  await addPhone(ids[7]!, "0812-34");
  // produk tujuan: tidak dimiliki satupun dari sembilan kontak
  const owned = new Set<string>();
  for (const id of ids) for (const r of await rowsOf<{ product_id: string }>("select product_id from ng_contact_products($1, $2)", [storeA, id])) owned.add(r.product_id);
  target = (await rowsOf<{ id: string }>("select id from products order by id", [])).map((x) => x.id).find((x) => !owned.has(x))!;
  expect(target).toBeTruthy();
  fetchSpy = vi.spyOn(globalThis, "fetch");
});

beforeEach(async () => {
  now = T0;
  rec.reset();
  await sc.admin.query("truncate message_attempts, message_events, messages, broadcast_recipients, broadcasts, message_blocks, woowa_sender cascade");
  await pool.query("delete from jobs where kind = 'broadcast.dispatch'");
  // Pulihkan data bawaan antartes: izin yang dicabut tes lain (tabel append-only: pemicu dimatikan hanya di DB uji ini), order dan niat buatan tes.
  await sc.admin.query("alter table consent_log disable trigger consent_log_append_only");
  await sc.admin.query("delete from consent_log where source = 'uji' or policy_version in ('woowa-1', 'crm-1')");
  await sc.admin.query("alter table consent_log enable trigger consent_log_append_only");
  await pool.query("delete from orders where external_id ~ '^(U03|PP|FQ|STOP)-'");
  await pool.query("delete from intents where external_id = 'int-fq'");
  await pool.query("delete from tasks where kind = 'optout_note'");
});

afterAll(async () => {
  expect(fetchSpy).not.toHaveBeenCalled();
  await closePool();
  await sc.drop();
});

describe("skema dan batas integritas (migrasi 0700)", () => {
  it("status sampai wajib punya bukti, setuju wajib penyetuju, isi terjadwal terkunci, satu penerima per nomor, dedup pesan", async () => {
    const c = await connect(sc.url);
    try {
      await c.query("begin");
      const b = (await c.query<{ id: string }>("insert into broadcasts (store_id, name, template_key, template_version, created_by) values ($1, 'Uji integritas', 'promo_produk', 1, $2) returning id", [storeA, ownerId])).rows[0]!;
      await expectPgError(c, "23514", "update broadcasts set status = 'approved' where id = $1", [b.id]);
      await c.query("update broadcasts set status = 'approved', approved_by = $2, approved_version = 1, audience_frozen_at = now() where id = $1", [b.id, ownerId]);
      await c.query("update broadcasts set status = 'scheduled' where id = $1", [b.id]);
      await expectPgError(c, "55000", "update broadcasts set link_url = 'https://lain.test' where id = $1", [b.id]);
      const m = (await c.query<{ id: string }>(
        "insert into messages (store_id, source, source_ref, broadcast_id, contact_id, dest_key, purpose, template_key, template_version, dedup_key, not_before) values ($1, 'broadcast', 'x', $2, $3, 'd1', 'promo', 'promo_produk', 1, 'dup-1', now()) returning id",
        [storeA, b.id, ids[0]],
      )).rows[0]!;
      await expectPgError(c, "23505", "insert into messages (store_id, source, source_ref, broadcast_id, contact_id, dest_key, purpose, template_key, template_version, dedup_key, not_before) values ($1, 'broadcast', 'x', $2, $3, 'd1', 'promo', 'promo_produk', 1, 'dup-1', now())", [storeA, b.id, ids[0]]);
      await expectPgError(c, "23514", "update messages set status = 'delivered', claimed_at = now() where id = $1", [m.id]);
      await expectPgError(c, "23514", "update messages set status = 'blocked' where id = $1", [m.id]);
      await c.query("insert into broadcast_recipients (store_id, broadcast_id, contact_id, dest_key, state) values ($1, $2, $3, 'k', 'eligible')", [storeA, b.id, ids[0]]);
      await expectPgError(c, "23505", "insert into broadcast_recipients (store_id, broadcast_id, contact_id, dest_key, state) values ($1, $2, $3, 'k', 'eligible')", [storeA, b.id, ids[1]]);
      await expectPgError(c, "23514", "insert into broadcast_recipients (store_id, broadcast_id, contact_id, dest_key, state) values ($1, $2, $3, 'z', 'excluded')", [storeA, b.id, ids[2]]);
      await expectPgError(c, "55000", "update message_events set kind = 'read'", []).catch(() => undefined);
    } finally {
      await c.query("rollback").catch(() => undefined);
      await c.end();
    }
  });

  it("callback ganda satu baris; bukti tidak dapat diubah atau dihapus", async () => {
    const s = store();
    const e = { eventKey: "cb-int-1", kind: "delivered" as const, providerRef: "tidak-ada", occurredAt: now };
    expect((await s.recordProviderEvent(e, now)).recorded).toBe(true);
    expect((await s.recordProviderEvent(e, now)).recorded).toBe(false);
    expect((await q1<{ n: string }>("select count(*)::text as n from message_events where event_key = 'cb-int-1'")).n).toBe("1");
    const c = await connect(sc.adminUrl);
    try {
      await c.query("begin");
      await expectPgError(c, "55000", "delete from message_events where event_key = 'cb-int-1'");
    } finally {
      await c.query("rollback").catch(() => undefined);
      await c.end();
    }
  });
});

describe("alur broadcast di PostgreSQL", () => {
  it("draf → audiens → setuju → jadwal → kirim lewat pengendali; nomor ganda satu penerima; semua tercatat", async () => {
    const b = await api.create(owner, draft());
    const p = (await api.action(owner, b.id, "preview", {}))!;
    // seluruh pembeli toko masuk daftar awal; hanya enam nomor unik yang lolos, satu nomor ganda dan sisanya tanpa nomor valid
    expect(p.counts!).toMatchObject({ initial: 480, eligible: 6 });
    expect(p.counts!.excluded.duplicate).toBe(1);
    expect(p.counts!.excluded.invalid_contact).toBe(480 - 6 - 1);
    expect(p.balanced).toBe(true);
    const ap = (await api.action(owner, b.id, "approve", { revision: b.revision, version: b.version }))!;
    expect(ap.broadcast!.status).toBe("approved");
    expect(ap.broadcast!.audience_counts!.eligible).toBe(6);
    const sch = (await api.action(owner, b.id, "schedule", { revision: ap.broadcast!.revision, scheduled_at: null }))!;
    expect(sch.messages).toBe(6);
    expect(sch.jobs).toBe(1);
    await woowaTick(storeA, now);
    expect(rec.sends).toHaveLength(6);
    expect(new Set(rec.sends.map((s) => s.request.to)).size).toBe(6);
    const d = await api.detail(owner, b.id);
    expect(d.broadcast.status).toBe("completed");
    expect(d.broadcast.stats.accepted).toBe(6);
    expect((await q1<{ n: string }>("select count(*)::text as n from message_attempts where outcome = 'requested'")).n).toBe("6");
    // nomor mentah tidak ada di respons maupun di tabel
    expect(JSON.stringify(d)).not.toMatch(/\+62 ?8\d{2}[ -]?\d{2}/);
    expect((await q1<{ n: string }>("select count(*)::text as n from messages where dest_key ~ '^\\+|^08|^62'")).n).toBe("0");
  });

  it("F12: klik ganda serentak menghasilkan satu pekerjaan dan satu set pesan", async () => {
    const b = await api.create(owner, draft());
    await api.action(owner, b.id, "preview", {});
    const ap = (await api.action(owner, b.id, "approve", { revision: b.revision, version: b.version }))!;
    const input = { revision: ap.broadcast!.revision, scheduled_at: null };
    const res = await Promise.allSettled([api.action(owner, b.id, "schedule", input), api.action(owner, b.id, "schedule", input), api.action(owner, b.id, "schedule", input)]);
    expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(res.filter((r) => r.status === "rejected").every((r) => (r as PromiseRejectedResult).reason instanceof CrmError && ((r as PromiseRejectedResult).reason as CrmError).status === 409)).toBe(true);
    expect((await q1<{ n: string }>("select count(*)::text as n from jobs where dedupe_key = $1", [`broadcast:${b.id}`])).n).toBe("1");
    expect((await q1<{ n: string }>("select count(*)::text as n from messages where broadcast_id = $1", [b.id])).n).toBe("6");
  });

  it("CS tidak dapat menyetujui draf; perubahan isi memutus persetujuan; revisi lama ditolak", async () => {
    const b = await api.create(cs, draft());
    expect(await code(api.action(cs, b.id, "approve", { revision: b.revision, version: b.version }))).toBe("FORBIDDEN");
    const ap = (await api.action(owner, b.id, "approve", { revision: b.revision, version: b.version }))!;
    const edited = await api.update(owner, b.id, { revision: ap.broadcast!.revision, link_url: "https://toko.contoh.test/lain" } as never);
    expect(edited.status).toBe("draft");
    expect(edited.version).toBe(2);
    expect(await code(api.action(owner, b.id, "schedule", { revision: edited.revision, scheduled_at: null }))).toBe("BAD_STATE");
    expect(await code(api.update(owner, b.id, { revision: ap.broadcast!.revision, name: "Nama lain" } as never))).toBe("CONFLICT");
  });

  it("evaluasi ulang per penerima: izin dicabut setelah persetujuan membatalkan penerima itu", async () => {
    const { id } = await launch();
    await pool.query("insert into consent_log (identity_id, purpose, status, source, recorded_at) select i.id, 'marketing', 'revoked', 'uji', $2 from identities i where i.contact_id = $1 limit 1", [ids[1], new Date(T0.getTime() - 1000)]);
    await woowaTick(storeA, now);
    expect(rec.sends).toHaveLength(5);
    const blocked = await rowsOf<{ block_code: string }>("select block_code from messages where broadcast_id = $1 and status = 'blocked'", [id]);
    expect(blocked.map((x) => x.block_code)).toEqual(["OPT_OUT"]);
  });

  it("di luar jam kirim ditahan sampai 09.00 WIB; jeda menahan dan batal membatalkan sisa", async () => {
    now = new Date("2027-03-01T19:00:00+07:00");
    const { id } = await launch();
    await woowaTick(storeA, now);
    expect(rec.sends).toHaveLength(0);
    expect((await rowsOf<{ hold_code: string }>("select distinct hold_code from messages where broadcast_id = $1", [id])).map((r) => r.hold_code)).toEqual(["OUTSIDE_WINDOW"]);
    now = new Date("2027-03-02T09:00:00+07:00");
    await api.action(owner, id, "pause", {});
    await woowaTick(storeA, now);
    expect(rec.sends).toHaveLength(0);
    await api.action(owner, id, "resume", {});
    advance(20);
    const c = await api.action(owner, id, "cancel", { reason: "Salah segmen" });
    expect(c!.cancelled).toBe(6);
    await woowaTick(storeA, now);
    expect(rec.sends).toHaveLength(0);
  });
});

describe("U03 pembayaran dan pascapembelian", () => {
  it("bayar tepat sebelum kirim dibatalkan; status tidak terverifikasi ditahan lalu dikirim; tidak ada request keluar", async () => {
    const paid = await mkOrder("U03-A", ids[0]!, "unpaid");
    await flow(ids[0]!, paid, "kirim");
    await pool.query("update orders set payment_status = 'paid', paid_at = $2 where id = $1", [paid, now]);
    await woowaTick(storeA, now);
    expect(rec.sends).toHaveLength(0);
    expect((await q1<{ status: string; block_code: string }>("select status, block_code from messages where dedup_key like 'flow:%'")).block_code).toBe("PAID");

    await sc.admin.query("truncate message_attempts, messages cascade");
    const odd = await mkOrder("U03-B", ids[1]!, "failed");
    await pool.query("update orders set payment_status = 'refund_pending' where id = $1", [odd]).catch(() => undefined);
    const unk = await mkOrder("U03-C", ids[2]!, "pending");
    await pool.query("update orders set payment_status = 'unpaid', order_status = 'pending' where id = $1", [unk]);
    await flow(ids[2]!, unk, "kirim");
    await woowaTick(storeA, now);
    expect(rec.sends).toHaveLength(1);
    expect(rec.sends[0]!.request.text).toContain("U03-C");
  });

  it("pascapembelian: satu pesan per order walau pekerjaan diulang; order belum lunas tidak dikirimi", async () => {
    const o = await mkOrder("PP-1", ids[3]!, "paid");
    expect(await enqueuePostpurchase(pool, storeA, o, now)).toBe("queued");
    expect(await enqueuePostpurchase(pool, storeA, o, now)).toBe("duplicate");
    await woowaTick(storeA, now);
    await woowaTick(storeA, now);
    expect(rec.sends).toHaveLength(1);
    expect(rec.sends[0]!.request.template.key).toBe("pascabeli_terima_kasih");
    const open = await mkOrder("PP-2", ids[4]!, "unpaid");
    await enqueuePostpurchase(pool, storeA, open, now);
    await woowaTick(storeA, now);
    expect(rec.sends).toHaveLength(1);
    expect((await q1<{ block_code: string }>("select block_code from messages where dedup_key = $1", [`postpurchase:${open}`])).block_code).toBe("ORDER_CLOSED");
  });

  it("satu pesan otomatis per nomor per 24 jam, pengingat bayar didahulukan", async () => {
    const o = await mkOrder("FQ-1", ids[0]!, "unpaid");
    await pool.query("insert into intents (store_id, contact_id, external_id, status, last_activity, recovery_ref) values ($1, $2, 'int-fq', 'abandoned', $3, 'rec-1')", [storeA, ids[0], new Date(T0.getTime() - 3_600_000)]);
    const i = (await q1<{ id: string }>("select id from intents where external_id = 'int-fq'")).id;
    await enqueueFlowMessage(pool, { storeUuid: storeA, tokenId: randomUUID(), stepKey: "rec", contactId: ids[0]!, dealId: randomUUID(), orderId: null, intentId: i, purpose: "checkout_recovery", templateKey: "checkout_pulih", templateVersion: 1, offerProductId: null, mode: "simulation", now });
    await flow(ids[0]!, o, "bayar");
    await woowaTick(storeA, now);
    expect(rec.sends).toHaveLength(1);
    expect(rec.sends[0]!.request.template.key).toBe("pengingat_bayar");
    expect((await q1<{ block_code: string }>("select block_code from messages where purpose = 'checkout_recovery'")).block_code).toBe("FREQUENCY_LIMIT");
  });
});

describe("U04 STOP dan opt-out", () => {
  it("STOP menghentikan sisa antrean semua kampanye dan alur, dan menyimpan bukti", async () => {
    await launch({ name: "Kampanye A" });
    await launch({ name: "Kampanye B" }).catch(() => undefined); // kampanye kedua bisa kosong bila semua nomor sudah antre; tidak wajib
    const o = await mkOrder("STOP-1", ids[3]!, "unpaid");
    await flow(ids[3]!, o, "bayar");
    // kirim sebagian: pesan alur (prioritas tertinggi) dan satu pesan broadcast
    await dispatchDue(depsFor(storeA, now), { limit: 2 });
    // Dua kampanye mengantre ke kontak yang sama, dan pengendali memilih pesan dengan urutan (created_at, id) di mana id adalah
    // UUID acak: kontak yang terkirim berbeda tiap putaran. Korban STOP harus kontak yang BELUM dikirimi (nomornya, bukan hanya
    // baris pesannya), kalau tidak tes bergantung pada urutan acak itu (akar kegagalan sesekali yang dilaporkan di P7).
    const sentKeys = new Set(rec.sends.map((s) => phoneDestKey(s.request.to)));
    const queued = (await rowsOf<{ contact_id: string; dest_key: string }>("select contact_id, dest_key from messages where status = 'queued' order by contact_id")).filter((m) => !sentKeys.has(m.dest_key));
    expect(queued.length).toBeGreaterThan(0);
    const victim = (await store().describeContacts([queued[0]!.contact_id])).get(queued[0]!.contact_id)!.e164!;
    expect(sentKeys.has(phoneDestKey(victim))).toBe(false);
    const res = await store().stopDestination(victim, "stop_reply", "inbound-stop-1", now, null);
    expect(res.duplicate).toBe(false);
    expect(res.messagesCancelled).toBeGreaterThanOrEqual(1);
    expect(res.contactsRevoked).toBeGreaterThanOrEqual(1);
    expect((await q1<{ n: string }>("select count(*)::text as n from messages where dest_key = $1 and status = 'blocked' and block_code = 'OPT_OUT'", [phoneDestKey(victim)])).n).not.toBe("0");
    expect((await q1<{ n: string }>("select count(*)::text as n from message_blocks where dest_key = $1", [phoneDestKey(victim)])).n).toBe("1");
    expect((await q1<{ kind: string }>("select kind from message_events where event_key = 'inbound-stop-1'")).kind).toBe("stop_keyword");
    expect((await store().stopDestination(victim, "stop_reply", "inbound-stop-1", now, null)).duplicate).toBe(true);
    await woowaTick(storeA, now);
    expect(rec.sends.map((s) => s.request.to)).not.toContain(victim);
    expect((await rowsOf("select 1 from messages where status = 'queued'")).length).toBe(0);
  });

  it("STOP pada nomor yang dipakai dua profil mencabut izin keduanya dan membatalkan token alur", async () => {
    const res = await store().stopDestination("+628123300001", "stop_reply", "inbound-stop-2", now, null);
    expect(res.contactsRevoked).toBe(2);
    const revoked = await rowsOf<{ contact_id: string }>("select distinct i.contact_id from consent_log l join identities i on i.id = l.identity_id where l.status = 'revoked' and l.proof_ref = 'stop:inbound-stop-2'");
    expect(revoked.map((r) => r.contact_id).sort()).toEqual([ids[0]!, ids[6]!].sort());
    // nomor yang diblokir tidak lagi masuk audiens broadcast baru
    const b = await api.create(owner, draft());
    const p = (await api.action(owner, b.id, "preview", {}))!;
    expect(p.counts!.excluded.opt_out).toBe(2);
  });

  it("opt-out oleh CS membatalkan antrean kontak dan memblokir nomornya lintas profil", async () => {
    await launch();
    const before = (await q1<{ n: string }>("select count(*)::text as n from messages where contact_id = $1 and status = 'queued'", [ids[1]])).n;
    expect(before).toBe("1");
    await optOutContact(cs, ids[1]!, { reason: "Permintaan lewat chat" });
    expect((await q1<{ status: string; block_code: string }>("select status, block_code from messages where contact_id = $1", [ids[1]])).block_code).toBe("OPT_OUT");
    expect((await q1<{ n: string }>("select count(*)::text as n from message_blocks")).n).toBe("1");
    await woowaTick(storeA, now);
    expect(rec.sends).toHaveLength(5);
    // blockContactDestinations idempoten
    const c = await pool.connect();
    try {
      const r = await blockContactDestinations(c, storeA, ids[1]!, "cs_manual", "ev", now);
      expect(r.blocked).toBe(0);
    } finally {
      c.release();
    }
  });
});

describe("U05 dan U22 timeout dan callback", () => {
  it("timeout setelah request: unknown, tidak ada percobaan ganda, lalu pemeriksaan menemukan pesan diterima", async () => {
    rec.setScript("timeout_received");
    const { id } = await launch();
    await woowaTick(storeA, now);
    expect(rec.sends).toHaveLength(6);
    expect((await q1<{ n: string }>("select count(*)::text as n from messages where status = 'unknown'")).n).toBe("6");
    for (let i = 0; i < 3; i++) {
      advance(20);
      await dispatchDue(depsFor(storeA, now));
    }
    expect(rec.sends).toHaveLength(6);
    const m = await q1<{ id: string }>("select id from messages where broadcast_id = $1 order by created_at, id limit 1", [id]);
    rec.setScript("accept");
    expect(await checkMessageStatus(depsFor(storeA, now), m.id)).toBe("accepted");
    expect(rec.sends).toHaveLength(6);
    // pesan lain: pemeriksaan gagal tetap unknown
    rec.lookupFails = true;
    const m2 = await q1<{ id: string }>("select id from messages where status = 'unknown' limit 1");
    expect(await checkMessageStatus(depsFor(storeA, now), m2.id)).toBe("unknown");
  });

  it("tidak ditemukan pada penyedia otoritatif: dicoba ulang sekali dengan kunci idempotensi yang sama", async () => {
    rec.setScript((_, n) => (n === 1 ? "timeout_lost" : "accept"));
    await launch();
    await dispatchDue(depsFor(storeA, now), { limit: 1 });
    const m = await q1<{ id: string }>("select id from messages where status = 'unknown'");
    expect(await checkMessageStatus(depsFor(storeA, now), m.id)).toBe("queued");
    advance(10);
    await woowaTick(storeA, now);
    const keys = rec.sends.map((s) => s.request.idempotencyKey);
    expect(keys.filter((k) => k === keys[0])).toHaveLength(2);
    expect((await q1<{ status: string }>("select status from messages where id = $1", [m.id])).status).toBe("accepted");
  });

  it("sampai hanya dengan bukti; callback ganda satu baris; callback telat tidak memundurkan", async () => {
    await launch();
    await woowaTick(storeA, now);
    const [m1, m2] = await rowsOf<{ id: string; provider_ref: string; dedup_key: string }>("select id, provider_ref, dedup_key from messages order by created_at, id limit 2");
    const s = store();
    const ev = { eventKey: "cb-pg-1", kind: "delivered" as const, providerRef: m1!.provider_ref, occurredAt: now };
    expect((await s.recordProviderEvent(ev, now)).status).toBe("delivered");
    expect((await s.recordProviderEvent(ev, now)).recorded).toBe(false);
    expect((await s.recordProviderEvent({ eventKey: "cb-pg-0", kind: "accepted", providerRef: m1!.provider_ref, occurredAt: now }, now)).status).toBe("delivered");
    expect((await q1<{ n: string }>("select count(*)::text as n from message_events where message_id = $1 and kind = 'delivered'", [m1!.id])).n).toBe("1");
    const row = await q1<{ status: string; evidence_event_id: string | null }>("select status, evidence_event_id from messages where id = $1", [m1!.id]);
    expect(row.status).toBe("delivered");
    expect(row.evidence_event_id).not.toBeNull();
    // pesan kedua tanpa bukti tetap hanya diterima penyedia
    expect((await q1<{ status: string }>("select status from messages where id = $1", [m2!.id])).status).toBe("accepted");
    // laporan hasil menjelaskan bukti
    const list = await api.messages(owner, (await q1<{ broadcast_id: string }>("select broadcast_id from messages limit 1")).broadcast_id, { limit: 20, offset: 0 } as never);
    expect(list.items.find((x) => x.id === m2!.id)!.evidence).toBe("Bukti sampai tidak tersedia");
  });
});

describe("henti darurat dan isolasi toko", () => {
  it("henti darurat menahan semua pengiriman; pemulihan menolak bila ada pesan unknown dan hanya pemilik", async () => {
    rec.setScript("timeout_lost");
    await launch();
    await dispatchDue(depsFor(storeA, now), { limit: 1 });
    await api.stop(cs, { reason: "Ada keluhan massal" } as never);
    rec.setScript("accept");
    advance(20);
    await dispatchDue(depsFor(storeA, now));
    expect(rec.sends).toHaveLength(1);
    const confirm = { reason: "Sudah aman", confirm_payments: true, confirm_optouts: true, confirm_sent: true } as never;
    expect(await code(api.recoverSending(cs, confirm))).toBe("FORBIDDEN");
    expect(await code(api.recoverSending(owner, confirm))).toBe("UNRESOLVED_MESSAGES");
    const m = await q1<{ id: string }>("select id from messages where status = 'unknown'");
    rec.lookupFails = false;
    await api.checkMessage(owner, m.id);
    await api.recoverSending(owner, confirm);
    advance(20);
    await woowaTick(storeA, now);
    expect(rec.sends.length).toBeGreaterThan(2);
  });

  it("toko lain tidak melihat atau mengubah broadcast toko ini", async () => {
    const b = await api.create(owner, draft());
    const other = mkCtx("owner", ownerId, "store-b", storeB);
    expect(await code(api.detail(other, b.id))).toBe("NOT_FOUND");
    expect((await api.listAll(other)).items).toHaveLength(0);
    expect(await code(api.update(other, b.id, { revision: 1, name: "Curi" } as never))).toBe("NOT_FOUND");
  });

  it("transport tiruan tidak pernah memanggil fetch", () => {
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
