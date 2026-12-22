// Peta Produk dan after-sales terhadap PostgreSQL (spesifikasi 2026-12-22 bagian 9). Jam virtual, kontak sintetis
// buatan tes, transport perekam: tidak ada pesan keluar (fetch dipantau).
import { createHmac } from "node:crypto";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { effectivePermissions, type Role } from "@/domain/permissions";
import type { AuthContext } from "@/server/auth";
import { isRestricted, UNRESTRICTED } from "@/server/auth-grants";
import { CrmError } from "@/server/crm/common";
import { importTags, optOutContact } from "@/server/crm/contacts";
import { activatePipeline, createPipeline, getPipeline, saveDraft } from "@/server/crm/pipelines";
import { activateMap, createTheme, listMaps, recordReply, saveMapDraft } from "@/server/crm/product-map";
import { runTick } from "@/server/crm/runtime";
import { patchTask } from "@/server/crm/tasks";
import { closePool } from "@/server/db/pool";
import { withTx } from "@/server/db/tx";
import { encryptValue } from "@/server/woowa/identity";
import { recordingTransport } from "@/server/woowa/index";
import { woowaTick } from "@/server/woowa/tick";
import { useTestMode } from "./auth-helpers";
import { connect, expectPgError } from "./helpers";
import { cloneSeeded, type ScalevCtx } from "./scalev-helpers";

let sc: ScalevCtx;
let pool: Pool;
let storeA: string;
let owner: AuthContext;
let viewer: AuthContext;
let ownerB: AuthContext;
let csUser: string;
let fetchSpy: ReturnType<typeof vi.spyOn>;
const P: Record<"src" | "bundle" | "istri" | "t2" | "t3" | "t4" | "webinar", string> = {} as never;
const C: Record<string, string> = {};

const T0 = new Date("2027-03-01T09:00:00+07:00");
const HOUR = 3_600_000;
const day = (d: number, minutes = 0) => new Date(T0.getTime() + d * 24 * HOUR + minutes * 60_000);
let seq = 0;

function mkCtx(role: Role, userId: string, code: string, storeUuid: string): AuthContext {
  return {
    user: { id: userId, login: role, name: role, initials: "XX", role, roles: [role] }, role, storeId: code, storeUuid, grants: UNRESTRICTED,
    permissions: effectivePermissions(role, isRestricted(UNRESTRICTED)), simulation: true, sessionId: null, mfaVerifiedAt: null,
  };
}

const q1 = async <T = Record<string, unknown>>(sql: string, args: unknown[] = []): Promise<T> => (await pool.query(sql, args)).rows[0] as T;
const rowsOf = async <T = Record<string, unknown>>(sql: string, args: unknown[] = []): Promise<T[]> => (await pool.query(sql, args)).rows as T[];
const setClock = (d: Date) => pool.query("insert into crm_clock (store_id, virtual_now) values ($1, $2) on conflict (store_id) do update set virtual_now = excluded.virtual_now", [storeA, d]);

async function contact(name: string): Promise<string> {
  const n = ++seq;
  const id = (await q1<{ id: string }>("insert into contacts (store_id, external_id, display_name, first_seen) values ($1, $2, $3, $4) returning id", [storeA, `PETA-${name}`, `Contoh ${name}`, day(-30)])).id;
  const raw = `+62812999${String(n).padStart(5, "0")}`;
  const identity = await q1<{ id: string }>(
    "insert into identities (contact_id, kind, namespace, lookup_hash, value_enc, verified_at) values ($1, 'phone', 'wa', $2, $3, $4) returning id",
    [id, createHmac("sha256", "uji").update(raw).digest("hex"), encryptValue(raw), day(-30)],
  );
  await pool.query("insert into consent_log (identity_id, purpose, status, source, proof_ref, recorded_at) values ($1, 'marketing', 'granted', 'uji', 'uji', $2)", [identity.id, day(-30)]);
  C[name] = id;
  return id;
}

async function paidOrder(contactId: string, productId: string, at: Date): Promise<string> {
  const ext = `PETA-O${++seq}`;
  return withTx(async (tx) => {
    const o = await tx.query<{ id: string }>(
      `insert into orders (store_id, contact_id, external_id, ordered_at, order_status, payment_status, paid_at, goods_net, invoice_total)
       values ($1, $2, $3, $4, 'pending', 'paid', $4, 50000, 50000) returning id`,
      [storeA, contactId, ext, at],
    );
    await tx.query("insert into order_items (store_id, order_id, product_id, external_line, qty, line_net, unit_cost_snapshot) values ($1, $2, $3, 'L1', 1, 50000, 0)", [storeA, o.rows[0]!.id, productId]);
    return o.rows[0]!.id;
  }, pool);
}

async function runAt(t: Date): Promise<void> {
  await setClock(t);
  await runTick(pool, storeA, t);
  await woowaTick(storeA, t);
}

const rung = (source: string, target: string, priority: number, over: Record<string, unknown> = {}) => ({
  source, target, kind: "upsell" as const, delay_hours: 0, valid_hours: 24, priority, template_key: "tawaran_upsell", active: true, ...over,
});

async function draftOf(themeId: string) {
  return (await listMaps(owner, {})).themes.find((t) => t.id === themeId)!.draft;
}

async function newTheme(name: string, rungs: ReturnType<typeof rung>[]): Promise<string> {
  const { id } = await createTheme(owner, { name, description: "" });
  await saveMapDraft(owner, id, { name, description: "", revision: (await draftOf(id))!.revision, rungs });
  await activateMap(owner, id, { revision: (await draftOf(id))!.revision, reason: "uji" });
  return id;
}

const offersOf = (contactId: string) =>
  rowsOf<{ id: string; stage: string; target: string; open: boolean; loss_reason: string | null }>(
    "select d.id, d.stage, f.target_id as target, d.closed_at is null as open, d.loss_reason from deals d join offers f on f.id = d.offer_id where d.contact_id = $1 order by d.opened_at, d.id",
    [contactId],
  );
const openOffers = async (contactId: string) => (await offersOf(contactId)).filter((o) => o.open);
const cardOf = (contactId: string) => q1<{ id: string; stage: string; loss_reason: string | null }>("select id, stage, loss_reason from deals where contact_id = $1 and kind = 'after_sales' order by opened_at desc limit 1", [contactId]);
const queueOf = (contactId: string) =>
  rowsOf<{ target: string; state: string; reason: string | null; rung_id: string }>(
    "select r.target_id as target, q.state, q.reason, q.rung_id from offer_queue q join theme_rungs r on r.id = q.rung_id where q.contact_id = $1 order by r.priority",
    [contactId],
  );
const petaMessage = (dealId: string) =>
  q1<{ status: string; hold_code: string | null; block_code: string | null; expires_at: Date; mode: string } | undefined>("select status, hold_code, block_code, expires_at, mode from messages where source = 'peta' and context->>'dealId' = $1", [dealId]);
const tokenOf = (contactId: string) =>
  q1<{ state: string; step_key: string; outcome: string | null }>("select t.state, t.outcome, s.step_key from flow_tokens t join steps s on s.id = t.current_step_id where t.contact_id = $1 order by t.created_at desc limit 1", [contactId]);
const code = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    return e instanceof CrmError ? e.code : e instanceof Error ? e.message : "ERR";
  }
  return "OK";
};

let themeNikah: string;

beforeAll(async () => {
  sc = await cloneSeeded();
  pool = sc.pool;
  useTestMode(sc.url);
  storeA = sc.demo.storeUuid;
  const user = async (login: string) => (await q1<{ id: string }>("select id from users where login = $1", [login])).id;
  const ownerId = await user("owner@ngajigaes.test");
  csUser = await user("cs@ngajigaes.test");
  owner = mkCtx("owner", ownerId, "store-demo", storeA);
  viewer = mkCtx("viewer", ownerId, "store-demo", storeA);
  ownerB = mkCtx("owner", ownerId, "store-b", sc.storeB.storeUuid);
  const byName = async (name: string) => (await q1<{ id: string }>("select distinct p.id from products p join product_map m on m.product_id = p.id where m.store_id = $1 and p.name = $2", [storeA, name])).id;
  P.src = await byName("365 Hari Bersama Al-Qur’an");
  P.bundle = await byName("Ngaji Pernikahan");
  P.istri = await byName("Istri Prioritas Allah");
  P.t2 = await byName("Fiqih Thaharah");
  // Dua produk tambahan khusus tes (toko demo hanya punya beberapa produk aktif).
  const extra = async (name: string) => {
    const id = (await q1<{ id: string }>("insert into products (sku, name, price, sales_status) values ($1, $1, 99000, 'active') returning id", [name])).id;
    await pool.query("insert into product_map (product_id, store_id, external_variant_id) values ($1, $2, $3)", [id, storeA, `uji-${name}`]);
    return id;
  };
  P.t3 = await extra("Uji Tangga Tiga");
  P.t4 = await extra("Uji Tangga Empat");
  P.webinar = await byName("Panduan Fiqih Umroh");
  fetchSpy = vi.spyOn(globalThis, "fetch");
  recordingTransport().reset();
  await pool.query("update pipelines set status = 'archived' where store_id = $1 and status in ('active', 'paused')", [storeA]);

  await setClock(day(-1));
  const ebook = await createPipeline(owner, { name: "After-sales e-book uji", template: "aftersales_ebook", params: { source_product_id: P.src, assignee_id: csUser } } as never);
  await activatePipeline(owner, ebook.id, { revision: 1 } as never, "peta-1");

  themeNikah = await newTheme("Pernikahan uji", [rung(P.src, P.istri, 1), rung(P.src, P.t2, 2), rung(P.src, P.t3, 3, { kind: "cross_sell", template_key: "tawaran_cross_sell" })]);
  // Tema kedua berbagi produk asal; tanpa pesan otomatis (tugas CS).
  await newTheme("Fikih uji", [rung(P.src, P.t4, 4, { kind: "cross_sell", template_key: null })]);

  for (const name of ["A", "B", "C", "D", "E", "F"]) await contact(name);
  await paidOrder(C.B!, P.bundle, day(-10)); // memiliki "Istri" lewat bundel, sebelum alur aktif
  for (const name of ["A", "B", "C", "D", "E", "F"]) await paidOrder(C[name]!, P.src, day(0));
  await runAt(day(0, 1));
}, 120_000);

afterAll(async () => {
  await closePool();
  await sc.drop();
});

describe("perjalanan after-sales", () => {
  it("akses aktif membuat kartu after-sales; peluang akuisisi tetap ada", async () => {
    expect(await cardOf(C.A!)).toMatchObject({ stage: "onboarding" });
    expect((await q1<{ n: string }>("select count(*)::text as n from deals where contact_id = $1 and kind = 'acquisition'", [C.A])).n).toBe("1");
    expect(await openOffers(C.A!)).toHaveLength(0);
  });

  it("uji 6: balasan WA membuat tugas CS dan menjeda alur; lanjut setelah tugas selesai", async () => {
    await setClock(day(1));
    expect(await withTx((tx) => recordReply(tx, storeA, C.C!, "balas-1", day(1)), pool)).toEqual({ recorded: true, task: true });
    expect(await withTx((tx) => recordReply(tx, storeA, C.C!, "balas-1", day(1)), pool)).toEqual({ recorded: false, task: false });
    expect(await withTx((tx) => recordReply(tx, storeA, C.C!, "balas-2", day(1)), pool)).toEqual({ recorded: true, task: false });
    await runAt(day(3, 5));
    expect(await cardOf(C.C!)).toMatchObject({ stage: "onboarding" });
    expect(await cardOf(C.A!)).toMatchObject({ stage: "follow_up" });
    const task = await q1<{ id: string }>("select id from tasks where contact_id = $1 and kind = 'reply' and status = 'open'", [C.C]);
    await patchTask(owner, task.id, { status: "done" } as never);
    await runAt(day(3, 10));
    expect(await cardOf(C.C!)).toMatchObject({ stage: "follow_up" });
  });

  it("uji 1-3: kandidat mendapat satu tawaran prioritas, sisanya antre; produk yang dimiliki lewat bundel dilewati", async () => {
    await runAt(day(7, 10));
    // Kontak F sudah menerima banyak pesan otomatis hampir 24 jam sebelum tawaran (uji 8).
    const fDest = (await q1<{ dest_key: string }>("select dest_key from messages where contact_id = $1 limit 1", [C.F])).dest_key;
    for (let i = 0; i < 8; i++) {
      await pool.query(
        `insert into messages (store_id, source, source_ref, contact_id, dest_key, purpose, mode, template_key, template_version, dedup_key, not_before, status, claimed_at)
         values ($1, 'flow', 'uji', $2, $3, 'info', 'simulation', 'aftersales_progres', 1, $4, $5, 'accepted', $5)`,
        [storeA, C.F, fDest, `uji-isi-${i}`, day(9, 15 - 23 * 60)],
      );
    }
    await runAt(day(9, 15));

    expect(await cardOf(C.A!)).toMatchObject({ stage: "kandidat" });
    expect((await openOffers(C.A!)).map((o) => o.target)).toEqual([P.istri]);
    expect((await queueOf(C.A!)).map((q) => [q.target, q.state])).toEqual([[P.istri, "offered"], [P.t2, "queued"], [P.t3, "queued"], [P.t4, "queued"]]);

    expect((await openOffers(C.B!)).map((o) => o.target)).toEqual([P.t2]);
    expect((await queueOf(C.B!))[0]).toMatchObject({ target: P.istri, state: "skipped", reason: "Produk sudah dimiliki" });
  });

  it("uji 8: batas frekuensi menunda tanpa membuang; masa berlaku tidak bergeser", async () => {
    const [offer] = await openOffers(C.F!);
    const held = (await petaMessage(offer!.id))!;
    expect(held).toMatchObject({ status: "queued", hold_code: "FREQUENCY_LIMIT", mode: "simulation" });
    expect(held.expires_at.getTime()).toBe(day(10, 15).getTime());
    await runAt(day(9, 90)); // pesan lama sudah keluar dari jendela 24 jam
    const after = (await petaMessage(offer!.id))!;
    expect(after.status).toBe("accepted");
    expect(after.expires_at.getTime()).toBe(held.expires_at.getTime());
    await runAt(day(9, 95));
    expect((await openOffers(C.F!))[0]).toMatchObject({ stage: "ditawari" });
  });

  it("uji 5: versi baru tidak mengubah tawaran terbuka dan antrean yang sudah ada", async () => {
    const before = await queueOf(C.A!);
    const themes = (await listMaps(owner, {})).themes;
    const nikah = themes.find((t) => t.id === themeNikah)!;
    const rungs = nikah.active!.rungs.map((r) => ({ key: r.key, source: r.source, target: r.target, kind: r.kind, delay_hours: 0, valid_hours: 1, priority: r.priority!, template_key: r.template_key, active: true }));
    await setClock(day(9, 100));
    await saveMapDraft(owner, themeNikah, { name: nikah.name, description: "", revision: 0, rungs });
    await activateMap(owner, themeNikah, { revision: (await draftOf(themeNikah))!.revision, reason: "masa berlaku jadi 1 jam" });
    await runAt(day(9, 200));
    expect((await openOffers(C.A!)).map((o) => o.target)).toEqual([P.istri]);
    expect((await queueOf(C.A!)).map((q) => q.rung_id)).toEqual(before.map((q) => q.rung_id));
  });

  it("uji 7: refund dan STOP menutup after-sales, tawaran dan antrean", async () => {
    await pool.query("update orders set payment_status = 'refunded' where contact_id = $1", [C.D]);
    await optOutContact(owner, C.E!, { reason: "balas STOP (uji)" });
    await runAt(day(9, 210));
    for (const [name, reason] of [["D", "Order asal direfund"], ["E", "Pelanggan minta berhenti (STOP)"]] as const) {
      expect(await openOffers(C[name]!), name).toHaveLength(0);
      expect((await queueOf(C[name]!)).filter((q) => q.state === "queued"), name).toHaveLength(0);
      const card = await cardOf(C[name]!);
      expect(card.stage, name).toBe("hilang");
      expect(card.loss_reason, name).toBe(reason);
      expect((await tokenOf(C[name]!)).state, name).not.toBe("waiting");
      expect((await q1<{ n: string }>("select count(*)::text as n from messages where contact_id = $1 and status = 'queued'", [C[name]])).n, name).toBe("0");
    }
  });

  it("uji 1: setelah kedaluwarsa, antrean berikutnya berjalan menurut prioritas; tetap satu tawaran aktif", async () => {
    await runAt(day(10, 30));
    const offers = await offersOf(C.A!);
    expect(offers.map((o) => [o.target, o.open])).toEqual([[P.istri, false], [P.t2, true]]);
    expect(offers[0]!.loss_reason).toBe("Kedaluwarsa");
    const over = await rowsOf<{ contact_id: string }>("select contact_id from deals where store_id = $1 and kind in ('upsell', 'cross_sell') and closed_at is null group by contact_id having count(*) > 1", [storeA]);
    expect(over).toHaveLength(0);
  });

  it("uji 11: angka Peta Produk sama dengan hitungan mentah peluang Alur B", async () => {
    await runAt(day(10, 40)); // pesan t2 terkirim, peluang menjadi ditawari
    await paidOrder(C.A!, P.t2, day(10, 60));
    await runAt(day(10, 70));
    expect((await offersOf(C.A!)).find((o) => o.target === P.t2)).toMatchObject({ stage: "menang" });

    const list = await listMaps(owner, { from: "2027-03-01", to: "2027-03-31" });
    const nikah = list.themes.find((t) => t.id === themeNikah)!;
    for (const target of [P.istri, P.t2, P.t3]) {
      const raw = await q1<{ offered: string; won: string; revenue: string }>(
        `select count(*)::text as offered, count(*) filter (where d.stage = 'menang')::text as won, coalesce(sum(d.actual_value) filter (where d.stage = 'menang'), 0)::text as revenue
           from deals d join offers f on f.id = d.offer_id
          where d.store_id = $1 and f.source_id = $2 and f.target_id = $3
            and exists (select 1 from stage_history h where h.deal_id = d.id and h.next_stage in ('ditawari', 'berminat'))`,
        [storeA, P.src, target],
      );
      const n = nikah.active!.rungs.find((r) => r.target === target)!.numbers;
      expect([n.offered, n.won, n.revenue], target).toEqual([Number(raw.offered), Number(raw.won), Number(raw.revenue)]);
    }
    expect(nikah.totals.won).toBe(1);
  });

  it("uji 9: impor tag CSV dry-run lalu cabang webinar hadir/absen", async () => {
    await setClock(day(20));
    const made = await createPipeline(owner, { name: "After-sales webinar uji", template: "aftersales_webinar", params: { source_product_id: P.webinar, assignee_id: csUser } } as never);
    const draft = (await getPipeline(owner, made.id)).draft!;
    const at: Record<string, string> = { tunggu_h1: "2027-03-22T10:00", tunggu_1jam: "2027-03-23T13:00", tunggu_usai: "2027-03-23T16:00" };
    const steps = draft.definition.steps.map((s) => (at[s.step_key] ? { ...s, config: { ...s.config, at: at[s.step_key] } } : s));
    const saved = await saveDraft(owner, made.id, { revision: draft.revision, steps, edges: draft.definition.edges } as never);
    await activatePipeline(owner, made.id, { revision: saved.revision } as never, "peta-webinar");

    const hadir = await contact("W1");
    const absen = await contact("W2");
    await paidOrder(hadir, P.webinar, day(20, 5));
    await paidOrder(absen, P.webinar, day(20, 5));
    await runAt(day(20, 10));

    const csv = `contact_id,tag\n${hadir},webinar-hadir:contoh\nPETA-W2,webinar-absen:contoh\ntidak-ada,webinar-hadir:contoh\n`;
    const dry = await importTags(owner, { csv, apply: false });
    expect(dry).toMatchObject({ applied: false, total: 3, to_add: 2, unmatched_count: 1 });
    expect((await q1<{ n: string }>("select count(*)::text as n from contact_tags where contact_id = any($1::uuid[])", [[hadir, absen]])).n).toBe("0");
    expect(await importTags(owner, { csv, apply: true })).toMatchObject({ applied: true, to_add: 2 });

    // Pengingat menurut waktu masuk: tepat waktu (hadir), masuk setelah jam H-1 (W3), masuk setelah acara selesai (W4).
    const wib = (v: string) => new Date(`2027-03-${v}:00+07:00`);
    await runAt(wib("22T10:01"));
    const telat = await contact("W3");
    await paidOrder(telat, P.webinar, wib("22T20:00"));
    await runAt(wib("22T20:01"));
    await runAt(wib("23T13:01"));
    await runAt(wib("23T16:05"));
    const usai = await contact("W4");
    await paidOrder(usai, P.webinar, wib("23T16:30"));
    await runAt(wib("23T16:31"));

    const queued = async (id: string) => (await rowsOf<{ step: string }>("select context->>'stepKey' as step from messages where contact_id = $1 and context->>'stepKey' in ('ingat_h1', 'ingat_1jam', 'rekaman') order by not_before", [id])).map((r) => r.step);
    expect(await queued(hadir)).toEqual(["ingat_h1", "ingat_1jam", "rekaman"]);
    expect(await queued(telat)).toEqual(["ingat_1jam", "rekaman"]);
    expect(await queued(usai)).toEqual(["rekaman"]);
    const skipped = async (id: string) =>
      (await rowsOf<{ step_key: string; reason: string }>("select s.step_key, h.reason from flow_history h join flow_tokens t on t.id = h.token_id join steps s on s.id = h.step_id where t.contact_id = $1 and h.result = 'message_skipped' order by h.left_at, s.step_key desc", [id])).map((r) => [r.step_key, r.reason]);
    expect(await skipped(hadir)).toEqual([]);
    expect(await skipped(telat)).toEqual([["ingat_h1", "PAST_TIME"]]);
    expect(await skipped(usai)).toEqual([["ingat_h1", "PAST_TIME"], ["ingat_1jam", "PAST_TIME"]]);
    const deadline = await q1<{ expires_at: Date }>("select expires_at from messages where contact_id = $1 and context->>'stepKey' = 'ingat_1jam'", [telat]);
    expect(deadline.expires_at.getTime()).toBe(wib("23T13:45").getTime());

    const stages = async (id: string) => (await rowsOf<{ next_stage: string }>("select h.next_stage from stage_history h join deals d on d.id = h.deal_id where d.contact_id = $1 and d.kind = 'after_sales' order by h.changed_at", [id])).map((r) => r.next_stage);
    expect(await stages(hadir)).toContain("minta_testimoni");
    expect(await stages(hadir)).not.toContain("follow_up");
    expect(await stages(absen)).toContain("follow_up");
    expect(await stages(absen)).not.toContain("minta_testimoni");
  });
});

describe("peta: validasi, izin dan isolasi", () => {
  it("uji 4: siklus dalam tema ditolak saat aktivasi; versi terbit terkunci di basis data", async () => {
    const { id } = await createTheme(owner, { name: "Siklus uji", description: "" });
    const saved = await saveMapDraft(owner, id, { name: "Siklus uji", description: "", revision: (await draftOf(id))!.revision, rungs: [rung(P.t2, P.t3, 1), rung(P.t3, P.t2, 1)] });
    expect(saved.issues.map((i) => i.code)).toContain("CYCLE");
    expect(await code(activateMap(owner, id, { revision: saved.revision, reason: "uji" }))).toBe("VALIDATION_FAILED");
    expect(await code(saveMapDraft(owner, id, { name: "Siklus uji", description: "", revision: saved.revision - 1, rungs: [] }))).toBe("REVISION_CONFLICT");

    const c = await connect(sc.url);
    await c.query("begin");
    try {
      await expectPgError(c, "55000", "update theme_rungs set priority = 9 where version_id in (select id from theme_versions where theme_id = $1 and status = 'active')", [themeNikah]);
    } finally {
      await c.end();
    }
  });

  it("uji 10: izin per peran, pengamat hanya angka aktif, isolasi toko", async () => {
    const can = (role: Role) => ["maps.summary", "maps.read", "maps.edit", "maps.activate"].filter((p) => effectivePermissions(role, false).includes(p as never));
    expect(can("owner")).toEqual(["maps.summary", "maps.read", "maps.edit", "maps.activate"]);
    expect(can("marketing")).toEqual(["maps.summary", "maps.read", "maps.edit"]);
    expect(can("cs")).toEqual(["maps.summary", "maps.read"]);
    expect(can("viewer")).toEqual(["maps.summary"]);

    const seen = await listMaps(viewer, {});
    expect(seen.templates).toEqual([]);
    expect(seen.products).toEqual([]);
    expect(seen.themes.every((t) => t.status === "active" && t.draft === null)).toBe(true);
    expect(seen.themes[0]!.active!.rungs[0]!).toMatchObject({ delay_hours: null, valid_hours: null, priority: null, template_key: null });

    expect((await listMaps(ownerB, {})).themes).toEqual([]);
    expect(await code(saveMapDraft(ownerB, themeNikah, { name: "Curi", description: "", revision: 0, rungs: [] }))).toBe("NOT_FOUND");
    expect(await code(activateMap(ownerB, themeNikah, { revision: 1, reason: "uji" }))).toBe("NOT_FOUND");
    await expect(withTx((tx) => recordReply(tx, sc.storeB.storeUuid, C.A!, "x", day(30)), pool)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("produk hilang di Scalev atau dijeda tidak ditawarkan; antreannya menunggu", async () => {
    await pool.query("update product_map set missing_at = $3 where store_id = $1 and product_id = $2", [storeA, P.istri, day(99)]);
    await pool.query("update products set sales_status = 'paused' where id = $1", [P.t2]);
    await contact("G");
    await paidOrder(C.G!, P.src, day(100));
    for (let d = 100; d <= 114 && !(await queueOf(C.G!)).some((q) => q.state === "offered"); d++) await runAt(day(d, 15));

    const offered = (await offersOf(C.G!)).map((o) => o.target);
    expect(offered).toContain(P.t3);
    expect(offered).not.toContain(P.istri);
    expect(offered).not.toContain(P.t2);
    const queued = (await queueOf(C.G!)).filter((q) => q.state === "queued").map((q) => q.target);
    expect(queued).toEqual(expect.arrayContaining([P.istri, P.t2]));

    await pool.query("update product_map set missing_at = null where store_id = $1 and product_id = $2", [storeA, P.istri]);
    await pool.query("update products set sales_status = 'active' where id = $1", [P.t2]);
  });

  it("uji 12: tidak ada pengiriman keluar", async () => {
    expect(fetchSpy).not.toHaveBeenCalled();
    expect((await q1<{ n: string }>("select count(*)::text as n from messages where store_id = $1 and mode <> 'simulation'", [storeA])).n).toBe("0");
    expect(recordingTransport().sends.length).toBeGreaterThan(0);
  });
});
