// P5 CRM dan pipeline terhadap PostgreSQL: versi terkunci, revisi 409, run mengunci versi, token, kepemilikan lewat
// bundel, izin dan STOP, isolasi toko. Jam virtual: tidak ada tidur nyata, tidak ada pesan keluar (fetch dipantau).
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { effectivePermissions, type Role } from "@/domain/permissions";
import type { AuthContext } from "@/server/auth";
import { isRestricted, UNRESTRICTED, type StoreGrants } from "@/server/auth-grants";
import { CrmError } from "@/server/crm/common";
import { getContact, listContacts, optOutContact } from "@/server/crm/contacts";
import {
  activatePipeline, createPipeline, getPipeline, listPipelines, monitorPipeline, newDraft, pausePipeline, resumePipeline, rollbackPipeline, saveDraft, validatePipeline,
} from "@/server/crm/pipelines";
import { runTick } from "@/server/crm/runtime";
import { listTasks, moveDealStage, patchTask } from "@/server/crm/tasks";
import { closePool } from "@/server/db/pool";
import { expectPgError } from "./helpers";
import { cloneSeeded, type ScalevCtx } from "./scalev-helpers";
import { useTestMode } from "./auth-helpers";
import { connect } from "./helpers";

let sc: ScalevCtx;
let pool: Pool;
let storeA: string;
let storeB: string;
let owner: AuthContext;
let csUser: string;
let fetchSpy: ReturnType<typeof vi.spyOn>;

const T0 = new Date("2027-03-01T09:00:00+07:00");
const at = (m: number) => new Date(T0.getTime() + m * 60_000);
let seq = 0;
const key = () => `k${++seq}`;

function mkCtx(role: Role, userId: string, code: string, storeUuid: string, grants: StoreGrants = UNRESTRICTED): AuthContext {
  return {
    user: { id: userId, login: role, name: role, initials: "XX", role, roles: [role] }, role, storeId: code, storeUuid, grants,
    permissions: effectivePermissions(role, isRestricted(grants)), simulation: true, sessionId: null, mfaVerifiedAt: null,
  };
}

const setClock = (d: Date) =>
  pool.query("insert into crm_clock (store_id, virtual_now) values ($1, $2) on conflict (store_id) do update set virtual_now = excluded.virtual_now", [storeA, d]);

async function contactsBy(consent: string, n: number, offset = 0): Promise<string[]> {
  const r = await pool.query<{ id: string }>(
    "select id from contacts c where store_id = $1 and ng_contact_consent(c.id, 'marketing') = $2 order by external_id::int, id limit $3 offset $4",
    [storeA, consent, n, offset],
  );
  return r.rows.map((x) => x.id);
}

interface OrderOpts { payment?: "unpaid" | "paid" | "unknown"; paidAt?: Date; products?: string[]; intent?: string | null }
async function mkOrder(ext: string, contactId: string, orderedAt: Date, o: OrderOpts = {}): Promise<string> {
  const c = await pool.connect();
  try {
    await c.query("begin");
    const price = 50_000 * Math.max(1, o.products?.length ?? 1);
    const pay = o.payment ?? "unpaid";
    const r = await c.query<{ id: string }>(
      `insert into orders (store_id, contact_id, external_id, ordered_at, order_status, payment_status, paid_at, goods_net, invoice_total, intent_id)
       values ($1, $2, $3, $4, 'pending', $5, $6, $7, $7, $8) returning id`,
      [storeA, contactId, ext, orderedAt, pay, pay === "paid" ? (o.paidAt ?? orderedAt) : null, price, o.intent ?? null],
    );
    let i = 0;
    for (const p of o.products ?? []) {
      await c.query(
        "insert into order_items (store_id, order_id, product_id, external_line, qty, line_net, unit_cost_snapshot) values ($1, $2, $3, $4, 1, 50000, 0)",
        [storeA, r.rows[0]!.id, p, `L${++i}`],
      );
    }
    await c.query("commit");
    return r.rows[0]!.id;
  } catch (e) {
    await c.query("rollback").catch(() => undefined);
    throw e;
  } finally {
    c.release();
  }
}

const q1 = async <T = Record<string, unknown>>(sql: string, args: unknown[] = []): Promise<T> => (await pool.query(sql, args)).rows[0] as T;
const rowsOf = async <T = Record<string, unknown>>(sql: string, args: unknown[] = []): Promise<T[]> => (await pool.query(sql, args)).rows as T[];

async function tokenOf(pipelineId: string, trigger: string) {
  return q1<{ id: string; state: string; outcome: string | null; resume_at: Date | null; version: number; step_key: string; recheck_count: number; deal_id: string; contact_id: string }>(
    `select t.id, t.state, t.outcome, t.resume_at, w.version, s.step_key, t.recheck_count, t.deal_id, t.contact_id
       from runs r join flow_tokens t on t.run_id = r.id join workflows w on w.id = t.workflow_id join steps s on s.id = t.current_step_id
      where r.pipeline_id = $1 and r.trigger_key = $2`,
    [pipelineId, trigger],
  );
}
const historyOf = (tokenId: string) =>
  rowsOf<{ step_key: string; result: string; reason: string | null }>(
    "select s.step_key, h.result, h.reason from flow_history h join steps s on s.id = h.step_id where h.token_id = $1 order by h.left_at, h.recorded_at, h.id",
    [tokenId],
  );

async function newPipeline(template: "payment_reminder" | "checkout_recovery" | "upsell" | "cross_sell", name: string, params: Record<string, string> = {}, activateAt = at(-60), clear = true) {
  // Alur aktif lain dengan pemicu dan tujuan pesan sama akan bentrok (disengaja); uji lain mengarsipkannya lebih dulu.
  if (clear) await pool.query("update pipelines set status = 'archived' where store_id = $1 and status in ('active', 'paused')", [storeA]);
  const made = await createPipeline(owner, { name, template, params: { assignee_id: csUser, ...params } } as never);
  await setClock(activateAt);
  const r = await activatePipeline(owner, made.id, { revision: 1 } as never, key());
  expect(r.replayed).toBe(false);
  return made.id;
}

let products: string[] = [];

beforeAll(async () => {
  sc = await cloneSeeded();
  pool = sc.pool;
  useTestMode(sc.url);
  storeA = sc.demo.storeUuid;
  storeB = sc.storeB.storeUuid;
  const u = await q1<{ id: string }>("select id from users where login = 'owner@ngajigaes.test'");
  csUser = (await q1<{ id: string }>("select id from users where login = 'cs@ngajigaes.test'")).id;
  owner = mkCtx("owner", u.id, "store-demo", storeA);
  products = (await rowsOf<{ product_id: string }>("select product_id from product_map where store_id = $1 order by external_variant_id::int limit 4", [storeA])).map((x) => x.product_id);
  fetchSpy = vi.spyOn(globalThis, "fetch");
});

afterAll(async () => {
  await closePool();
  await sc.drop();
});

describe("migrasi dan batas integritas", () => {
  it("versi non-draf terkunci; siklus dan dua pemicu ditolak di basis data; kunci unik lintas versi", async () => {
    const id = await newPipeline("payment_reminder", "Uji integritas");
    const c = await connect(sc.url);
    await c.query("begin");
    try {
      // blok versi aktif tidak boleh diubah (55000)
      await expectPgError(c, "55000", "update steps set label = 'ubah' where workflow_id = (select id from workflows where pipeline_id = $1 and status = 'active') and step_key = 'tunggu'", [id]);
      // draf berisi siklus tidak boleh diaktifkan langsung di tabel
      const d = await newDraft(owner, id);
      const wf = d.id;
      await c.query("update steps set label = label where workflow_id = $1 and false", [wf]);
      await c.query("delete from flow_edges where workflow_id = $1 and from_step_id = (select id from steps where workflow_id = $1 and step_key = 'kirim')", [wf]);
      await c.query("insert into flow_edges (store_id, workflow_id, from_step_id, to_step_id, port) values ($1, $2, (select id from steps where workflow_id = $2 and step_key = 'kirim'), (select id from steps where workflow_id = $2 and step_key = 'tunggu'), 'next')", [storeA, wf]);
      await c.query("update workflows set status = 'superseded' where status = 'active' and pipeline_id = $1", [id]);
      await expectPgError(c, "23514", "update workflows set status = 'active', published_at = now() where id = $1", [wf]);
    } finally {
      await c.end();
    }
    // run kedua dengan kunci pemicu yang sama pada versi lain ditolak (unique pipeline_id + trigger_key)
    const w2 = await q1<{ id: string }>("select id from workflows where pipeline_id = $1 order by version limit 1", [id]);
    const cc = await connect(sc.url);
    await cc.query("begin");
    try {
      await cc.query("insert into runs (store_id, pipeline_id, workflow_id, trigger_key) values ($1, $2, $3, 'order.created:UNIK-1')", [storeA, id, w2.id]);
      await expectPgError(cc, "23505", "insert into runs (store_id, pipeline_id, workflow_id, trigger_key) values ($1, $2, $3, 'order.created:UNIK-1')", [storeA, id, w2.id]);
    } finally {
      await cc.end();
    }
  });

  it("tahap menang tanpa bukti bayar ditolak; API tahap manual melindungi status lunas", async () => {
    const [contact] = await contactsBy("granted", 1, 50);
    const unpaid = await mkOrder("TEST-NOPAY-1", contact!, at(-500), { payment: "unpaid" });
    const c = await connect(sc.url);
    await c.query("begin");
    try {
      await expectPgError(
        c, "23514",
        "insert into deals (store_id, contact_id, kind, stage, result_order_id, closed_at) values ($1, $2, 'acquisition', 'menang', $3, now())",
        [storeA, contact, unpaid],
      );
    } finally {
      await c.end();
    }
    const d = await q1<{ id: string }>(
      "insert into deals (store_id, contact_id, kind, stage, result_order_id) values ($1, $2, 'acquisition', 'menunggu_bayar', $3) returning id",
      [storeA, contact, unpaid],
    );
    await expect(moveDealStage(owner, d.id, { stage: "menang", reason: "manual saja" })).rejects.toMatchObject({ code: "PAYMENT_PROTECTED", status: 422 });
    await moveDealStage(owner, d.id, { stage: "checkout_terhenti", reason: "uji manual" });
    expect((await q1<{ n: string }>("select count(*)::text as n from stage_history where deal_id = $1 and source = 'manual'", [d.id])).n).toBe("1");
  });
});

describe("U20/F11: ubah jeda 60 -> 90 menit", () => {
  it("run mengunci versi; peserta lama tetap 60, baru 90; pemicu yang sama tidak membuat run kedua; keduanya berhenti bila lunas", async () => {
    const [a, b, c] = await contactsBy("granted", 3, 100);
    const id = await newPipeline("payment_reminder", "Pengingat uji versi");
    await mkOrder("V-O1", a!, at(0));
    await runTick(pool, storeA, at(1));
    const t1 = await tokenOf(id, "order.created:V-O1");
    expect(t1).toMatchObject({ state: "waiting", version: 1 });
    expect(t1.resume_at!.getTime()).toBe(at(60).getTime());

    // pemilik ubah timer 60 -> 90 dan aktifkan v2
    const d = await newDraft(owner, id);
    const detail = await getPipeline(owner, id);
    expect(d.version).toBe(2);
    const steps = detail.draft!.definition.steps.map((s) => (s.step_key === "tunggu" ? { ...s, label: "Tunggu 90 menit", config: { ...s.config, amount: 90 } } : s));
    const saved = await saveDraft(owner, id, { revision: detail.draft!.revision, steps, edges: detail.draft!.definition.edges } as never);
    await setClock(at(5));
    const act = await activatePipeline(owner, id, { revision: saved.revision } as never, key());
    expect(act).toMatchObject({ version: 2, previous_version: 1, participants_in_previous: 1 });

    await mkOrder("V-O2", b!, at(10));
    await mkOrder("V-O3", c!, at(10));
    await runTick(pool, storeA, at(11));
    const t2 = await tokenOf(id, "order.created:V-O2");
    expect(t2).toMatchObject({ state: "waiting", version: 2 });
    expect(t2.resume_at!.getTime()).toBe(at(100).getTime());
    // peserta lama tidak berubah oleh aktivasi v2
    expect((await tokenOf(id, "order.created:V-O1")).resume_at!.getTime()).toBe(at(60).getTime());
    // pemicu yang sama diproses ulang setelah pergantian versi: tidak ada run baru
    const before = (await q1<{ n: string }>("select count(*)::text as n from runs where pipeline_id = $1", [id])).n;
    await runTick(pool, storeA, at(12));
    expect((await q1<{ n: string }>("select count(*)::text as n from runs where pipeline_id = $1", [id])).n).toBe(before);

    // O3 lunas sebelum pengingat (menit 30); O1 tidak lunas dan mencapai timer 60
    await pool.query("update orders set payment_status = 'paid', paid_at = $1 where external_id = 'V-O3'", [at(30)]);
    await runTick(pool, storeA, at(31));
    const t3 = await tokenOf(id, "order.created:V-O3");
    expect(t3.state).toBe("done");
    expect(t3.step_key).toBe("selesai_lunas");
    expect((await historyOf(t3.id)).map((h) => h.result)).not.toContain("message_recorded");
    expect((await historyOf(t3.id)).find((h) => h.step_key === "tunggu")).toMatchObject({ result: "woken", reason: "WOKEN_PAID" });

    await runTick(pool, storeA, at(61));
    const t1b = await tokenOf(id, "order.created:V-O1");
    expect(t1b.state).toBe("done");
    expect((await historyOf(t1b.id)).map((h) => h.result)).toContain("message_recorded");
    // peserta baru (90 menit) belum sampai
    expect((await tokenOf(id, "order.created:V-O2")).state).toBe("waiting");
    await runTick(pool, storeA, at(101));
    expect((await historyOf((await tokenOf(id, "order.created:V-O2")).id)).map((h) => h.result)).toContain("message_recorded");

    // Pantau: dua versi terlihat dan alasan berhenti dapat dijelaskan
    const m1 = await monitorPipeline(owner, id, { version: 1, cursor: 0, limit: 20 });
    const m2 = await monitorPipeline(owner, id, { version: 2, cursor: 0, limit: 20 });
    expect(m1.definition.steps.find((s) => s.step_key === "tunggu")!.config).toMatchObject({ amount: 60 });
    expect(m2.definition.steps.find((s) => s.step_key === "tunggu")!.config).toMatchObject({ amount: 90 });
    expect(m1.versions.map((v) => [v.version, v.status])).toEqual([[2, "active"], [1, "superseded"]]);
    expect(m2.outcomes.every((o) => o.reason.length > 0)).toBe(true);
    const part = await monitorPipeline(owner, id, { version: 2, step: "selesai_lunas", cursor: 0, limit: 20 });
    expect(part.participants[0]!.reason).toMatch(/Selesai/);
    // omzet tidak disentuh: paid_at order lunas tetap nilai sumber
    expect((await q1<{ paid_at: Date }>("select paid_at from orders where external_id = 'V-O3'")).paid_at.getTime()).toBe(at(30).getTime());
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("U02: checkout terhenti lalu menjadi order", () => {
  it("pemulihan dibatalkan dan order baru belum menyumbang omzet", async () => {
    const [contact] = await contactsBy("granted", 1, 120);
    const id = await newPipeline("checkout_recovery", "Pemulihan uji", {}, at(190));
    const intent = await q1<{ id: string }>(
      "insert into intents (store_id, contact_id, external_id, status, last_activity) values ($1, $2, 'INT-U02', 'abandoned', $3) returning id",
      [storeA, contact, at(200)],
    );
    await runTick(pool, storeA, at(201));
    const t = await tokenOf(id, "intent.abandoned:INT-U02");
    expect(t).toMatchObject({ state: "waiting" });
    expect(t.resume_at!.getTime()).toBe(at(230).getTime());
    // pelanggan menyelesaikan checkout menjadi order (belum bayar)
    await mkOrder("U02-ORDER", contact!, at(215), { intent: intent.id });
    await pool.query("update intents set status = 'completed' where id = $1", [intent.id]);
    await runTick(pool, storeA, at(231));
    const after = await tokenOf(id, "intent.abandoned:INT-U02");
    expect(after.state).toBe("done");
    expect(after.step_key).toBe("selesai_aktif");
    expect((await historyOf(after.id)).map((h) => h.result)).not.toContain("message_recorded");
    const ord = await q1<{ paid_at: Date | null; payment_status: string }>("select paid_at, payment_status from orders where external_id = 'U02-ORDER'");
    expect(ord.paid_at).toBeNull();
    const deal = await q1<{ stage: string; result_order_id: string | null }>("select stage, result_order_id from deals where id = $1", [after.deal_id]);
    expect(deal.result_order_id).not.toBeNull();
    expect(deal.stage).toBe("menunggu_bayar");
  });
});

describe("status tidak pasti ditangani eksplisit", () => {
  it("ditahan, diperiksa ulang tiga kali, lalu tugas CS tanpa pesan", async () => {
    const [contact] = await contactsBy("granted", 1, 130);
    const id = await newPipeline("payment_reminder", "Status tak pasti", {}, at(290));
    await mkOrder("UNK-1", contact!, at(300), { payment: "unknown" });
    await runTick(pool, storeA, at(301));
    expect((await tokenOf(id, "order.created:UNK-1")).state).toBe("waiting");
    await runTick(pool, storeA, at(361));
    let t = await tokenOf(id, "order.created:UNK-1");
    expect(t).toMatchObject({ state: "held", recheck_count: 1 });
    await runTick(pool, storeA, at(376));
    await runTick(pool, storeA, at(391));
    expect((await tokenOf(id, "order.created:UNK-1")).recheck_count).toBe(3);
    const mon = await monitorPipeline(owner, id, { step: "cek_bayar", cursor: 0, limit: 5 });
    expect(mon.participants[0]!.reason).toMatch(/belum pasti/);
    await runTick(pool, storeA, at(406));
    t = await tokenOf(id, "order.created:UNK-1");
    expect(t).toMatchObject({ state: "done", outcome: "needs_cs", step_key: "selesai_cs" });
    const h = (await historyOf(t.id)).map((x) => x.result);
    expect(h).toContain("branch_unknown");
    expect(h).not.toContain("message_recorded");
    const task = await q1<{ assignee_id: string; title: string; status: string }>("select assignee_id, title, status from tasks where deal_id = $1", [t.deal_id]);
    expect(task.assignee_id).toBe(csUser);
    expect(task.status).toBe("open");
    // tugas muncul pada antrean CS pemiliknya
    const cs = mkCtx("cs", csUser, "store-demo", storeA);
    const tasks = await listTasks(cs, { filter: "open", cursor: 0, limit: 50 });
    expect(tasks.items.some((x) => x.id === undefined)).toBe(false);
    expect(tasks.total).toBeGreaterThanOrEqual(1);
  });
});

describe("U21: jeda alur, cabut izin, lanjutkan", () => {
  it("STOP diproses saat dijeda; pesan dibatalkan dengan alasan; rollback tidak menghidupkannya", async () => {
    const [contact] = await contactsBy("granted", 1, 140);
    const id = await newPipeline("payment_reminder", "STOP saat jeda", {}, at(390));
    await mkOrder("STOP-1", contact!, at(400));
    await runTick(pool, storeA, at(401));
    expect((await tokenOf(id, "order.created:STOP-1")).state).toBe("waiting");

    await pausePipeline(owner, id, "Periksa naskah");
    await expect(pausePipeline(owner, id, "dua kali")).rejects.toMatchObject({ status: 409 });
    // timer lewat saat dijeda: tidak ada yang berjalan
    await runTick(pool, storeA, at(470));
    expect((await tokenOf(id, "order.created:STOP-1")).state).toBe("waiting");

    const out = await optOutContact(owner, contact!, { reason: "Pelanggan membalas STOP via WhatsApp" });
    expect(out).toMatchObject({ ok: true, marketing_consent: "revoked", tokens_cancelled: 1 });
    const t = await tokenOf(id, "order.created:STOP-1");
    expect(t).toMatchObject({ state: "cancelled", outcome: "OPT_OUT" });
    expect((await historyOf(t.id)).at(-1)).toMatchObject({ result: "cancelled", reason: "OPT_OUT" });
    const detail = await getContact(owner, contact!);
    expect(detail.consent.marketing).toBe("revoked");
    expect(detail.monitoring.find((m) => m.reason_code === "OPT_OUT")?.reason).toMatch(/STOP/);
    expect(detail.tasks.some((x) => x.title.includes("dihentikan") && x.note?.includes("STOP"))).toBe(true);

    const r = await resumePipeline(owner, id, "Naskah beres");
    expect(r.status).toBe("active");
    await runTick(pool, storeA, at(480));
    expect((await tokenOf(id, "order.created:STOP-1")).state).toBe("cancelled");
    // STOP kedua idempoten; riwayat izin append-only
    expect((await optOutContact(owner, contact!, { reason: "Ulang" })).identities_revoked).toBe(0);
    const c = await connect(sc.adminUrl);
    await c.query("begin");
    try {
      await expectPgError(c, "55000", "update consent_log set status = 'granted'");
    } finally {
      await c.end();
    }
    // kembalikan versi: v1 aktif lagi, tetapi token yang sudah dibatalkan tidak hidup
    await newDraft(owner, id);
    const d = await getPipeline(owner, id);
    await saveDraft(owner, id, { revision: d.draft!.revision, steps: d.draft!.definition.steps, edges: d.draft!.definition.edges } as never);
    await activatePipeline(owner, id, {} as never, key());
    expect((await rollbackPipeline(owner, id, 1, "Kembali ke naskah awal")).version).toBe(1);
    await runTick(pool, storeA, at(500));
    expect((await tokenOf(id, "order.created:STOP-1")).state).toBe("cancelled");
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("U07: kepemilikan lewat bundel", () => {
  it("tidak ada promosi produk yang sudah dimiliki lewat bundel; yang belum memiliki ditawari", async () => {
    const [bundle, component, source] = [products[0]!, products[1]!, products[2]!];
    await pool.query("insert into bundle_lines (bundle_id, component_id, quantity) values ($1, $2, 1) on conflict do nothing", [bundle, component]);
    const free = await rowsOf<{ id: string }>(
      "select c.id from contacts c where c.store_id = $1 and ng_contact_consent(c.id, 'marketing') = 'granted' and not ng_contact_owns($1, c.id, $2) and not ng_contact_owns($1, c.id, $3) and not ng_contact_owns($1, c.id, $4) order by c.external_id::int limit 2",
      [storeA, component, source, bundle],
    );
    const [f, g] = [free[0]!.id, free[1]!.id];
    const id = await newPipeline("upsell", "Upsell uji bundel", { source_product_id: source, target_product_id: component }, at(590));
    // F membeli bundel lebih dulu (memiliki komponen lewat bundel), lalu produk asal; G hanya produk asal
    await mkOrder("BUN-F0", f!, at(-1000), { payment: "paid", products: [bundle] });
    const owned = await rowsOf<{ product_id: string; via_bundle_id: string | null }>("select product_id, via_bundle_id from ng_contact_products($1, $2)", [storeA, f]);
    expect(owned.find((x) => x.product_id === component)).toMatchObject({ via_bundle_id: bundle });
    const detailF = await getContact(owner, f!);
    expect(detailF.ownership.find((x) => x.product_id === component)?.via_bundle?.name).toBeTruthy();

    await mkOrder("BUN-F1", f!, at(600), { payment: "paid", paidAt: at(601), products: [source] });
    await mkOrder("BUN-G1", g!, at(600), { payment: "paid", paidAt: at(602), products: [source] });
    await runTick(pool, storeA, at(603));
    // tunggu 2 hari
    await runTick(pool, storeA, at(603 + 2 * 24 * 60 + 5));
    const tf = await tokenOf(id, "access.granted:BUN-F1");
    const tg = await tokenOf(id, "access.granted:BUN-G1");
    expect(tf.step_key).toBe("lewati");
    expect((await historyOf(tf.id)).map((h) => h.result)).not.toContain("message_recorded");
    expect((await q1<{ n: string }>("select count(*)::text as n from deals where kind = 'upsell' and contact_id = $1", [f])).n).toBe("0");
    expect(tg.state).toBe("done");
    expect((await historyOf(tg.id)).map((h) => h.result)).toEqual(expect.arrayContaining(["offer_created", "message_recorded"]));
    const deal = await q1<{ origin_order_id: string; result_order_id: string | null; stage: string; offer_id: string }>(
      "select origin_order_id, result_order_id, stage, offer_id from deals where kind = 'upsell' and contact_id = $1",
      [g],
    );
    expect(deal.stage).toBe("siap_ditawari");
    expect(deal.result_order_id).toBeNull(); // order asal dipisahkan dari hasil penawaran
    expect(deal.origin_order_id).toBeTruthy();
    // satu order asal tidak boleh memicu penawaran yang sama dua kali
    const c = await connect(sc.url);
    await c.query("begin");
    try {
      await expectPgError(c, "23505", "insert into deals (store_id, contact_id, kind, offer_id, origin_order_id, stage) values ($1, $2, 'upsell', $3, $4, 'kandidat')", [storeA, g, deal.offer_id, deal.origin_order_id]);
    } finally {
      await c.end();
    }
  });
});

describe("dua penyunting bersamaan dan aktivasi tertolak", () => {
  it("revisi lama ditolak 409 dan draf pemenang tidak tertimpa (race nyata)", async () => {
    const made = await createPipeline(owner, { name: "Race", template: "payment_reminder", params: { assignee_id: csUser } } as never);
    const d = await getPipeline(owner, made.id);
    const rev = d.draft!.revision;
    const base = d.draft!.definition;
    const mk = (label: string) => base.steps.map((s) => (s.step_key === "selesai" ? { ...s, label } : s));
    const res = await Promise.allSettled([
      saveDraft(owner, made.id, { revision: rev, steps: mk("Dari A"), edges: base.edges } as never),
      saveDraft(owner, made.id, { revision: rev, steps: mk("Dari B"), edges: base.edges } as never),
    ]);
    const ok = res.filter((r) => r.status === "fulfilled");
    const bad = res.filter((r) => r.status === "rejected") as PromiseRejectedResult[];
    expect(ok).toHaveLength(1);
    expect(bad).toHaveLength(1);
    expect(bad[0]!.reason).toBeInstanceOf(CrmError);
    expect(bad[0]!.reason).toMatchObject({ status: 409, code: "REVISION_CONFLICT" });
    expect(bad[0]!.reason.extra.current_revision).toBe(rev + 1);
    const winner = (ok[0] as PromiseFulfilledResult<{ revision: number }>).value;
    expect(winner.revision).toBe(rev + 1);
    const final = await getPipeline(owner, made.id);
    expect(final.draft!.revision).toBe(rev + 1);
    expect(["Dari A", "Dari B"]).toContain(final.draft!.definition.steps.find((s) => s.step_key === "selesai")!.label);
    // simpan salinan lewat definition (opsi 'simpan salinan' dari dialog konflik)
    const copy = await createPipeline(owner, { name: "Salinan konflik", definition: { steps: mk("Salinan"), edges: base.edges } } as never);
    expect((await getPipeline(owner, copy.id)).draft!.definition.steps.find((s) => s.step_key === "selesai")!.label).toBe("Salinan");
  });

  it("U19: aktivasi ditolak dengan penanda blok dan versi aktif sebelumnya tetap berjalan", async () => {
    const [contact] = await contactsBy("granted", 1, 160);
    const id = await newPipeline("payment_reminder", "Aktivasi tertolak", {}, at(990));
    await mkOrder("ACT-1", contact!, at(1000));
    await runTick(pool, storeA, at(1001));
    await newDraft(owner, id);
    const d = await getPipeline(owner, id);
    const steps = d.draft!.definition.steps.map((s) => (s.step_key === "kirim" ? { ...s, config: { connection: "woowa", purpose: "payment_reminder", variables: {} } } : s));
    const edges = d.draft!.definition.edges.filter((e) => e.from !== "kirim").concat([{ from: "kirim", to: "tunggu", port: "next" }]);
    const saved = await saveDraft(owner, id, { revision: d.draft!.revision, steps, edges } as never);
    expect(saved.issues.map((i) => i.code)).toEqual(expect.arrayContaining(["CYCLE", "MESSAGE_NO_TEMPLATE"]));
    const v = await validatePipeline(owner, id, {} as never);
    expect(v.valid).toBe(false);
    await expect(activatePipeline(owner, id, { revision: saved.revision } as never, key())).rejects.toMatchObject({
      status: 422, code: "VALIDATION_FAILED", extra: { issues: expect.arrayContaining([expect.objectContaining({ code: "MESSAGE_NO_TEMPLATE", step_key: "kirim" })]) },
    });
    const after = await getPipeline(owner, id);
    expect(after.active!.version).toBe(1);
    expect(after.pipeline.status).toBe("active");
    // peserta di versi aktif tetap diproses
    await runTick(pool, storeA, at(1062));
    expect((await tokenOf(id, "order.created:ACT-1")).state).toBe("done");
    // klik ganda aktivasi draf valid: kunci idempotensi
    const fix = await saveDraft(owner, id, { revision: saved.revision, steps: d.draft!.definition.steps, edges: d.draft!.definition.edges } as never);
    const k = key();
    const first = await activatePipeline(owner, id, { revision: fix.revision } as never, k);
    const second = await activatePipeline(owner, id, { revision: fix.revision } as never, k);
    expect(first.replayed).toBe(false);
    expect(second).toMatchObject({ replayed: true, version: 2 });
  });

  it("bentrok dengan alur aktif lain untuk pemicu dan tujuan pesan yang sama ditolak", async () => {
    await newPipeline("payment_reminder", "Pengingat aktif asli", {}, at(5000));
    const made = await createPipeline(owner, { name: "Pengingat kembar", template: "payment_reminder", params: { assignee_id: csUser } } as never);
    await expect(activatePipeline(owner, made.id, { revision: 1 } as never, key())).rejects.toMatchObject({
      code: "VALIDATION_FAILED", extra: { issues: expect.arrayContaining([expect.objectContaining({ code: "CONFLICT_OTHER_PIPELINE" })]) },
    });
  });
});

describe("akses, toko dan cakupan", () => {
  it("toko lain tidak melihat kontak atau alur toko ini; PIC hanya kontaknya; produk-saja ditolak", async () => {
    const some = (await listContacts(owner, { tab: "all", cursor: 0, limit: 1 })).items[0]!;
    const csB = mkCtx("cs", csUser, "store-b", storeB);
    await expect(getContact(csB, some.id)).rejects.toMatchObject({ status: 404 });
    expect((await listContacts(csB, { tab: "all", cursor: 0, limit: 5 })).total).toBe(20);
    const pl = (await listPipelines(owner)).pipelines[0]!;
    await expect(getPipeline(csB, pl.id)).rejects.toMatchObject({ status: 404 });
    expect((await listPipelines(csB)).pipelines).toHaveLength(0);

    // PIC (assigned): hanya kontak yang ditugaskan
    await pool.query("update contacts set owner_id = $1 where id = $2", [csUser, some.id]);
    const pic = mkCtx("cs", csUser, "store-demo", storeA, { products: [], assignedOnly: true, assignedContacts: [] });
    const mine = await listContacts(pic, { tab: "all", cursor: 0, limit: 50 });
    expect(mine.items.map((x) => x.id)).toEqual([some.id]);
    const other = (await listContacts(owner, { tab: "all", cursor: 0, limit: 5 })).items.find((x) => x.id !== some.id)!;
    await expect(getContact(pic, other.id)).rejects.toMatchObject({ status: 404 });
    // akun dibatasi produk (bukan PIC) tidak membuka kontak
    const prodOnly = mkCtx("marketing", csUser, "store-demo", storeA, { products: ["product-0"], assignedOnly: false, assignedContacts: null });
    await expect(listContacts(prodOnly, { tab: "all", cursor: 0, limit: 5 })).rejects.toMatchObject({ status: 403 });

    // identitas: marketing tersamarkan, CS penuh
    const mk = mkCtx("marketing", csUser, "store-demo", storeA);
    expect((await listContacts(mk, { tab: "all", cursor: 0, limit: 1 })).items[0]!.name).toMatch(/\*/);
    expect((await listContacts(owner, { tab: "all", cursor: 0, limit: 1 })).items[0]!.name).not.toMatch(/\*/);
  });

  it("tugas: tenggat memakai jam virtual; ubah status dan PIC dicatat", async () => {
    await setClock(at(5000));
    const cs = mkCtx("cs", csUser, "store-demo", storeA);
    const late = await listTasks(cs, { filter: "late", cursor: 0, limit: 50 });
    expect(late.items.length).toBeGreaterThan(0);
    expect(late.items.every((t) => t.late)).toBe(true);
    const t = late.items[0]!;
    await patchTask(cs, t.id, { status: "done" });
    const done = await listTasks(cs, { filter: "done", cursor: 0, limit: 50 });
    expect(done.items.some((x) => x.id === t.id)).toBe(true);
    await expect(patchTask(cs, t.id, { assignee_id: "bukan-uuid" })).rejects.toMatchObject({ status: 422 });
  });

  it("tidak ada pesan keluar sepanjang pengujian", () => {
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
