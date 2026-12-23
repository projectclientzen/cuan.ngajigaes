import { describe, expect, inject, it } from "vitest";
import { connect, expectPgError, one, rolledBack } from "./helpers";

const url = inject("seededAdminUrl");

// Peta ID berasal dari data seed: toko demo (A) dan toko B.
async function ids(c: Awaited<ReturnType<typeof connect>>) {
  const q = (sql: string, v: unknown[] = []) => one<{ id: string }>(c, sql, v).then((r) => r.id);
  const A = await q("select id from stores where code = 'store-demo'");
  const B = await q("select id from stores where code = 'store-b'");
  return {
    A,
    B,
    connA: await q("select id from connections where store_id = $1 and provider = 'scalev'", [A]),
    connB: await q("select id from connections where store_id = $1 and provider = 'scalev'", [B]),
    contactA: await q("select id from contacts where store_id = $1 limit 1", [A]),
    contactB: await q("select id from contacts where store_id = $1 limit 1", [B]),
    prodA: await q("select pm.product_id as id from product_map pm where pm.store_id = $1 limit 1", [A]),
    prodB: await q("select pm.product_id as id from product_map pm where pm.store_id = $1 limit 1", [B]),
    orderA: await q("select id from orders where store_id = $1 and paid_at is not null limit 1", [A]),
    orderB: await q("select id from orders where store_id = $1 and paid_at is not null limit 1", [B]),
  };
}

const EVENT = `insert into event_inbox (store_id, connection_id, source, external_event_id, kind, signature_valid, payload, payload_sha256)
               values ($1, $2, $3, $4, 'payment.received', true, '{}'::jsonb, 'x')`;

describe("event_inbox: idempotensi per (toko, sumber, id event)", () => {
  it("duplikat ditolak (23505); toko atau sumber lain boleh memakai id yang sama", async () => {
    await rolledBack(url, async (c) => {
      const i = await ids(c);
      await c.query(EVENT, [i.A, i.connA, "scalev", "evt-1"]);
      await expectPgError(c, "23505", EVENT, [i.A, i.connA, "scalev", "evt-1"]);
      await c.query(EVENT, [i.B, i.connB, "scalev", "evt-1"]); // toko lain: sah
      // koneksi Meta/WooWa toko A tidak sama dengan Scalev; id event sama dengan sumber berbeda sah
      const woowa = await one<{ id: string }>(c, "select id from connections where store_id = $1 and provider = 'woowa'", [i.A]);
      await c.query(EVENT, [i.A, woowa.id, "woowa", "evt-1"]);
    });
  });

  it("koneksi harus milik toko dan penyedia yang sama", async () => {
    await rolledBack(url, async (c) => {
      const i = await ids(c);
      await expectPgError(c, "23503", EVENT, [i.A, i.connB, "scalev", "evt-x"]); // koneksi toko B untuk toko A
      await expectPgError(c, "23503", EVENT, [i.A, i.connA, "woowa", "evt-y"]); // sumber tidak cocok dengan koneksi
    });
  });

  it("event bertanda tangan tidak valid hanya boleh disimpan sebagai karantina", async () => {
    await rolledBack(url, async (c) => {
      const i = await ids(c);
      const ins = (state: string) =>
        `insert into event_inbox (store_id, connection_id, source, external_event_id, kind, signature_valid, state, payload, payload_sha256)
         values ($1, $2, 'scalev', 'evt-bad', 'payment.received', false, '${state}', '{}'::jsonb, 'x')`;
      await expectPgError(c, "23514", ins("received"), [i.A, i.connA]);
      await c.query(ins("quarantined"), [i.A, i.connA]);
    });
  });
});

describe("FK toko-sama menolak lintas toko", () => {
  it("order: kontak toko lain ditolak", async () => {
    await rolledBack(url, async (c) => {
      const i = await ids(c);
      const ins = "insert into orders (store_id, contact_id, external_id, ordered_at, goods_net, invoice_total) values ($1, $2, 'X-1', now(), 1000, 1000)";
      await expectPgError(c, "23503", ins, [i.A, i.contactB]);
      await c.query(ins, [i.A, i.contactA]); // toko sama: sah
    });
  });

  it("order_items: order toko lain atau produk yang tidak dipetakan di toko itu ditolak", async () => {
    await rolledBack(url, async (c) => {
      const i = await ids(c);
      const ins = "insert into order_items (store_id, order_id, product_id, external_line, qty, line_net) values ($1, $2, $3, 'L9', 1, 0)";
      await expectPgError(c, "23503", ins, [i.A, i.orderB, i.prodA]); // order milik B ditulis sebagai toko A
      await expectPgError(c, "23503", ins, [i.A, i.orderA, i.prodB]); // produk hanya terpetakan di B
    });
  });

  it("payments dan refunds: order toko lain ditolak", async () => {
    await rolledBack(url, async (c) => {
      const i = await ids(c);
      await expectPgError(c, "23503", "insert into payments (store_id, order_id, external_payment_id, amount, status) values ($1, $2, 'P9', 1, 'pending')", [i.A, i.orderB]);
      await expectPgError(c, "23503", "insert into refunds (store_id, order_id, external_ref, amount) values ($1, $2, 'R9', 1)", [i.A, i.orderB]);
    });
  });

  it("refund_lines: item harus milik order yang sama dengan refund", async () => {
    await rolledBack(url, async (c) => {
      const i = await ids(c);
      const refund = await one<{ id: string }>(c, "insert into refunds (store_id, order_id, external_ref, amount) values ($1, $2, 'R1', 100) returning id", [i.A, i.orderA]);
      const otherItem = await one<{ id: string }>(c, "select id from order_items where order_id <> $1 and store_id = $2 limit 1", [i.orderA, i.A]);
      await expectPgError(c, "23503", "insert into refund_lines (store_id, order_id, refund_id, item_id, amount) values ($1, $2, $3, $4, 1)", [i.A, i.orderA, refund.id, otherItem.id]);
      const own = await one<{ id: string }>(c, "select id from order_items where order_id = $1", [i.orderA]);
      await c.query("insert into refund_lines (store_id, order_id, refund_id, item_id, amount) values ($1, $2, $3, $4, 1)", [i.A, i.orderA, refund.id, own.id]);
    });
  });

  it("intent: kontak toko lain ditolak; access_grants: produk harus terpetakan di toko grant", async () => {
    await rolledBack(url, async (c) => {
      const i = await ids(c);
      await expectPgError(c, "23503", "insert into intents (store_id, contact_id, external_id) values ($1, $2, 'I-1')", [i.A, i.contactB]);
      const user = await one<{ id: string }>(c, "select id from users where login = 'cs@ngajigaes.test'");
      await expectPgError(c, "23503", "insert into access_grants (user_id, store_id, product_id, scope) values ($1, $2, $3, 'product')", [user.id, i.A, i.prodB]);
      await expectPgError(c, "23514", "insert into access_grants (user_id, store_id, scope) values ($1, $2, 'product')", [user.id, i.B]); // scope product tanpa produk
    });
  });

  it("ID order yang sama sah di toko berbeda tetapi unik di dalam satu toko", async () => {
    await rolledBack(url, async (c) => {
      const i = await ids(c);
      const n = await one<{ n: string }>(c, "select count(*)::text as n from orders where external_id = 'NG15795'");
      expect(n.n).toBe("2"); // seed: toko demo dan toko B
      await expectPgError(c, "23505", "insert into orders (store_id, external_id, ordered_at, goods_net, invoice_total) values ($1, 'NG15795', now(), 1, 1)", [i.A]);
    });
  });
});

describe("aturan integritas pembayaran dan uang", () => {
  it("paid_at pertama hanya ditulis sekali", async () => {
    await rolledBack(url, async (c) => {
      const i = await ids(c);
      const o = await one<{ id: string }>(c, "insert into orders (store_id, external_id, ordered_at, goods_net, invoice_total) values ($1, 'PA-1', now(), 10, 10) returning id", [i.A]);
      await c.query("update orders set paid_at = coalesce(paid_at, '2026-12-10T03:00:00Z'), payment_status = 'paid' where id = $1", [o.id]);
      // retry dengan waktu lain lewat pola coalesce tidak mengubah apa pun
      await c.query("update orders set paid_at = coalesce(paid_at, '2026-12-11T03:00:00Z') where id = $1", [o.id]);
      const r = await one<{ paid_at: Date; paid_on: string }>(c, "select paid_at, to_char(paid_on, 'YYYY-MM-DD') as paid_on from orders where id = $1", [o.id]);
      expect(r.paid_at.toISOString()).toBe("2026-12-10T03:00:00.000Z");
      expect(r.paid_on).toBe("2026-12-10");
      await expectPgError(c, "23514", "update orders set paid_at = '2026-12-12T03:00:00Z' where id = $1", [o.id]);
      await expectPgError(c, "23514", "update orders set paid_at = null where id = $1", [o.id]);
    });
  });

  it("tanggal bisnis WIB: 17.30 UTC adalah hari berikutnya", async () => {
    await rolledBack(url, async (c) => {
      const i = await ids(c);
      const o = await one<{ d: string }>(c, "insert into orders (store_id, external_id, ordered_at, paid_at, payment_status, goods_net, invoice_total) values ($1, 'WIB-1', now(), '2026-12-15T17:30:00Z', 'paid', 1, 1) returning to_char(paid_on, 'YYYY-MM-DD') as d", [i.A]);
      expect(o.d).toBe("2026-12-16");
    });
  });

  it("status bayar tanpa waktu bayar masuk antrean rekonsiliasi (paid_at_missing)", async () => {
    await rolledBack(url, async (c) => {
      const i = await ids(c);
      const o = await one<{ m: boolean }>(c, "insert into orders (store_id, external_id, ordered_at, payment_status, goods_net, invoice_total) values ($1, 'SET-1', now(), 'settled', 1, 1) returning paid_at_missing as m", [i.A]);
      expect(o.m).toBe(true);
    });
  });

  it("jumlah line_net harus sama dengan goods_net saat commit", async () => {
    const c = await connect(url);
    try {
      const i = await ids(c);
      await c.query("BEGIN");
      const o = await one<{ id: string }>(c, "insert into orders (store_id, external_id, ordered_at, goods_net, invoice_total) values ($1, 'SUM-1', now(), 100, 100) returning id", [i.A]);
      await c.query("insert into order_items (store_id, order_id, product_id, external_line, qty, line_net) values ($1, $2, $3, 'L1', 1, 60)", [i.A, o.id, i.prodA]);
      // item kedua sengaja menyisakan selisih; pemeriksaan ditunda sampai COMMIT
      await c.query("insert into order_items (store_id, order_id, product_id, external_line, qty, line_net) values ($1, $2, $3, 'L2', 1, 30)", [i.A, o.id, i.prodA]);
      await expect(c.query("COMMIT")).rejects.toMatchObject({ code: "23514" });
      await c.query("ROLLBACK").catch(() => undefined);

      await c.query("BEGIN");
      const o2 = await one<{ id: string }>(c, "insert into orders (store_id, external_id, ordered_at, goods_net, invoice_total) values ($1, 'SUM-2', now(), 100, 100) returning id", [i.A]);
      await c.query("insert into order_items (store_id, order_id, product_id, external_line, qty, line_net) values ($1, $2, $3, 'L1', 1, 60), ($1, $2, $3, 'L2', 1, 40)", [i.A, o2.id, i.prodA]);
      await c.query("COMMIT"); // cocok: sah
      await c.query("delete from orders where id = $1", [o2.id]); // bersihkan (cascade ke item)
    } finally {
      await c.end();
    }
  });

  it("refund terkonfirmasi memerlukan bukti dan waktu konfirmasi", async () => {
    await rolledBack(url, async (c) => {
      const i = await ids(c);
      await expectPgError(c, "23514", "insert into refunds (store_id, order_id, external_ref, amount, status) values ($1, $2, 'RC-1', 10, 'confirmed')", [i.A, i.orderA]);
      await c.query("insert into refunds (store_id, order_id, external_ref, amount, status, evidence_ref, refunded_at) values ($1, $2, 'RC-2', 10, 'confirmed', 'bukti-1', now())", [i.A, i.orderA]);
    });
  });
});

describe("tabel append-only", () => {
  it("audit_log dan consent_log menolak UPDATE dan DELETE", async () => {
    await rolledBack(url, async (c) => {
      await expectPgError(c, "55000", "update audit_log set action = 'x'");
      await expectPgError(c, "55000", "delete from audit_log");
      await expectPgError(c, "55000", "update consent_log set status = 'revoked'");
      await expectPgError(c, "55000", "delete from consent_log");
    });
  });
});

describe("data seed: pengguna, peran dan akses", () => {
  it("lima peran ada dan ada pengguna yang hanya punya akses store-b", async () => {
    const c = await connect(url);
    try {
      const roles = await c.query<{ r: string }>("select distinct roles[1] as r from users order by 1");
      expect(roles.rows.map((x) => x.r)).toEqual(["cs", "finance", "marketing", "owner", "viewer"]);
      const onlyB = await c.query<{ login: string }>(
        `select u.login from users u
          where exists (select 1 from access_grants g join stores s on s.id = g.store_id where g.user_id = u.id and s.code = 'store-b')
            and not exists (select 1 from access_grants g join stores s on s.id = g.store_id where g.user_id = u.id and s.code <> 'store-b')`,
      );
      expect(onlyB.rows.map((x) => x.login)).toEqual(["cs.b@ngajigaes.test"]);
      const scoped = await c.query("select count(*)::int as n from access_grants g join users u on u.id = g.user_id where u.login = 'marketing.produk@ngajigaes.test' and g.scope = 'product'");
      expect(scoped.rows[0].n).toBe(2);
      const pw = await c.query("select count(*)::int as n from users where password_hash like 'scrypt$%'");
      expect(pw.rows[0].n).toBe(7);
    } finally {
      await c.end();
    }
  });
});
