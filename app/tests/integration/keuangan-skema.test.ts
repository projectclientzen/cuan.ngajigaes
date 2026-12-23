// Batas integritas keuangan di database (ERD 9): HPP, biaya, alokasi, pencairan, refund dan rencana.
import { describe, expect, inject, it } from "vitest";
import { buildScenario, addRefundB } from "./keuangan-helpers";
import { expectPgError, one, rolledBack } from "./helpers";

const url = inject("seededAdminUrl");

describe("cost_versions (HPP berversi)", () => {
  it("nol harus dikonfirmasi; konfirmasi hanya untuk nol; versi unik per produk dan tanggal; append-only", async () => {
    await rolledBack(url, async (c) => {
      const s = await buildScenario(c);
      const ins = "insert into cost_versions (product_id, effective_at, unit_cost, zero_confirmed) values ($1, $2, $3, $4)";
      await expectPgError(c, "23514", ins, [s.prodC, "2026-11-01T00:00:00+07:00", 0, false]); // nol tanpa konfirmasi
      await expectPgError(c, "23514", ins, [s.prodC, "2026-11-01T00:00:00+07:00", 5, true]); // konfirmasi untuk nilai > 0
      await c.query(ins, [s.prodC, "2026-11-01T00:00:00+07:00", 0, true]); // nol sah
      await expectPgError(c, "23505", ins, [s.prodC, "2026-11-01T00:00:00+07:00", 1, false]); // tanggal berlaku sama
      await c.query(ins, [s.prodC, "2026-12-01T00:00:00+07:00", 3000, false]); // versi baru
      await expectPgError(c, "55000", "update cost_versions set unit_cost = 1 where product_id = $1", [s.prodC]);
      await expectPgError(c, "55000", "delete from cost_versions where product_id = $1", [s.prodC]);
    });
  });
});

describe("expenses dan alokasi ke item", () => {
  const exp = `insert into expenses (store_id, order_id, cost_class, category, amount, booked_on, source, external_ref)
               values ($1, $2, $3, $4, $5, '2026-11-20', 'simulation', $6) returning id`;

  it("jenis cocok kategori; referensi wajib; referensi unik per toko (satu biaya sekali); nol sah", async () => {
    await rolledBack(url, async (c) => {
      const s = await buildScenario(c);
      await expectPgError(c, "23514", exp, [s.store, null, "operating", "transaction_fee", 10, "R1"]);
      await expectPgError(c, "23514", exp.replace("$6", "null"), [s.store, null, "variable", "transaction_fee", 10]);
      await expectPgError(c, "23514", exp, [s.store, null, "variable", "transaction_fee", -1, "R1"]);
      await c.query(exp, [s.store, null, "variable", "transaction_fee", 0, "R0"]);
      await c.query(exp, [s.store, s.o1.id, "variable", "transaction_fee", 4250, "R1"]);
      await expectPgError(c, "23505", exp, [s.store, s.o1.id, "variable", "transaction_fee", 4250, "R1"]);
    });
  });

  it("biaya tidak bisa terikat order toko lain; nilai tak bisa diubah; tak bisa dihapus; batal wajib beralasan", async () => {
    await rolledBack(url, async (c) => {
      const s = await buildScenario(c);
      const other = (await one<{ id: string }>(c, "select o.id from orders o join stores st on st.id = o.store_id where st.code = 'store-demo' limit 1")).id;
      await expectPgError(c, "23503", exp, [s.store, other, "variable", "transaction_fee", 10, "X1"]);
      const e = (await one<{ id: string }>(c, exp, [s.store, s.o1.id, "variable", "transaction_fee", 4250, "R1"])).id;
      await expectPgError(c, "55000", "update expenses set amount = 1 where id = $1", [e]);
      await expectPgError(c, "55000", "delete from expenses where id = $1", [e]);
      await expectPgError(c, "23514", "update expenses set voided_at = now() where id = $1", [e]);
      await c.query("update expenses set voided_at = now(), void_reason = 'salah', voided_by = (select id from users limit 1) where id = $1", [e]);
      await expectPgError(c, "55000", "update expenses set note = 'x' where id = $1", [e]); // sudah dibatalkan
    });
  });

  it("alokasi ke item: jumlah harus sama dengan biaya (cocok dengan transaksi asal); item harus milik order yang sama", async () => {
    await rolledBack(url, async (c) => {
      const s = await buildScenario(c);
      const e = (await one<{ id: string }>(c, exp, [s.store, s.o1.id, "variable", "transaction_fee", 4250, "R1"])).id;
      const alloc = "insert into expense_allocations (store_id, expense_id, order_id, item_id, amount) values ($1, $2, $3, $4, $5)";
      await c.query(alloc, [s.store, e, s.o1.id, s.o1.itemA, 2364]);
      // 2364 ≠ 4250: pemeriksaan jumlah gagal saat COMMIT (dipaksa lewat set constraints immediate)
      await expect(c.query("set constraints all immediate")).rejects.toThrow(/jumlah alokasi/);
    });
    await rolledBack(url, async (c) => {
      const s = await buildScenario(c);
      const e = (await one<{ id: string }>(c, exp, [s.store, s.o1.id, "variable", "transaction_fee", 4250, "R1"])).id;
      const alloc = "insert into expense_allocations (store_id, expense_id, order_id, item_id, amount) values ($1, $2, $3, $4, $5)";
      await c.query(alloc, [s.store, e, s.o1.id, s.o1.itemA, 2364]);
      await c.query(alloc, [s.store, e, s.o1.id, s.o1.itemB, 1886]);
      await c.query("set constraints all immediate"); // 2364 + 1886 = 4250: lolos
      // item order lain ditolak
      const o2 = (await one<{ id: string }>(c, "insert into orders (store_id, external_id, ordered_at, goods_net, invoice_total) values ($1, 'FIN-O2', now(), 100, 100) returning id", [s.store])).id;
      const i2 = (await one<{ id: string }>(c, "insert into order_items (store_id, order_id, product_id, external_line, qty, line_net) values ($1, $2, $3, 'L1', 1, 100) returning id", [s.store, o2, s.prodA])).id;
      await expectPgError(c, "23503", alloc, [s.store, e, s.o1.id, i2, 1]);
    });
  });
});

describe("pencairan dan mutasi", () => {
  async function payoutBase(c: Awaited<ReturnType<typeof buildScenario>> extends never ? never : import("pg").Client) {
    const s = await buildScenario(c);
    const fee = (await one<{ id: string }>(c, "insert into expenses (store_id, order_id, cost_class, category, amount, booked_on, source, external_ref) values ($1, $2, 'variable', 'transaction_fee', 4250, '2026-11-20', 'simulation', 'F1') returning id", [s.store, s.o1.id])).id;
    return { s, fee };
  }
  const po = "insert into payouts (store_id, external_ref, requested_at, transferred_at, amount_net, status) values ($1, $2, '2026-11-25T09:00:00+07:00', '2026-11-25T12:00:00+07:00', $3, 'transferred') returning id";
  const line = "insert into payout_lines (store_id, payout_id, kind, payment_id, expense_id, amount_signed, note) values ($1, $2, $3, $4, $5, $6, $7)";

  it("jumlah mutasi harus sama dengan amount_net; potongan fee bertanda negatif dan mengacu biaya yang sudah ada", async () => {
    await rolledBack(url, async (c) => {
      const { s, fee } = await payoutBase(c);
      const p = (await one<{ id: string }>(c, po, [s.store, "PO-1", 165_750])).id;
      await c.query(line, [s.store, p, "payment", s.o1.payment, null, 170_000, null]);
      await c.query(line, [s.store, p, "fee", null, fee, -4_250, null]);
      await c.query("set constraints all immediate"); // 170000 - 4250 = 165750 lolos
      // bentuk baris salah: fee bertanda positif, payment tanpa sumber, adjustment tanpa catatan
      await expectPgError(c, "23514", line, [s.store, p, "fee", null, fee, 4_250, null]);
      await expectPgError(c, "23514", line, [s.store, p, "payment", null, null, 10, null]);
      await expectPgError(c, "23514", line, [s.store, p, "adjustment", null, null, -10, null]);
      // sumber dari toko lain ditolak oleh FK komposit toko-sama
      const other = (await one<{ id: string }>(c, "select p.id from payments p join stores st on st.id = p.store_id where st.code = 'store-demo' limit 1")).id;
      await expectPgError(c, "23503", line, [s.store, p, "payment", other, null, 10, null]);
    });
    await rolledBack(url, async (c) => {
      const { s } = await payoutBase(c);
      const p = (await one<{ id: string }>(c, po, [s.store, "PO-2", 100])).id;
      await c.query(line, [s.store, p, "payment", s.o1.payment, null, 170_000, null]);
      await expect(c.query("set constraints all immediate")).rejects.toThrow(/jumlah mutasi/);
    });
  });

  it("pencairan parsial: total terpakai per pembayaran tidak boleh melebihi nilainya", async () => {
    await rolledBack(url, async (c) => {
      const { s } = await payoutBase(c);
      const p1 = (await one<{ id: string }>(c, po, [s.store, "PO-A", 100_000])).id;
      const p2 = (await one<{ id: string }>(c, po, [s.store, "PO-B", 70_000])).id;
      await c.query(line, [s.store, p1, "payment", s.o1.payment, null, 100_000, null]);
      await c.query(line, [s.store, p2, "payment", s.o1.payment, null, 70_000, null]);
      await c.query("set constraints all immediate"); // 100000 + 70000 = 170000 = nilai pembayaran: lolos
    });
    await rolledBack(url, async (c) => {
      const { s } = await payoutBase(c);
      const p1 = (await one<{ id: string }>(c, po, [s.store, "PO-A", 100_000])).id;
      const p2 = (await one<{ id: string }>(c, po, [s.store, "PO-B", 80_000])).id;
      await c.query(line, [s.store, p1, "payment", s.o1.payment, null, 100_000, null]);
      await c.query(line, [s.store, p2, "payment", s.o1.payment, null, 80_000, null]);
      await expect(c.query("set constraints all immediate")).rejects.toThrow(/melebihi nilainya/);
    });
  });

  it("status dan tanggal konsisten; bank_amount ikut tanggal masuk bank; unik per toko", async () => {
    await rolledBack(url, async (c) => {
      const s = await buildScenario(c);
      const ins = "insert into payouts (store_id, external_ref, requested_at, transferred_at, bank_received_at, amount_net, bank_amount, status) values ($1, $2, now(), $3, $4, 10, $5, $6)";
      await expectPgError(c, "23514", ins, [s.store, "P1", null, null, null, "transferred"]); // dikirim tanpa tanggal kirim
      await expectPgError(c, "23514", ins, [s.store, "P2", "2026-11-25T00:00:00Z", null, null, "received"]); // masuk bank tanpa tanggal bank
      await expectPgError(c, "23514", ins, [s.store, "P3", "2026-11-25T00:00:00Z", "2026-11-26T00:00:00Z", null, "received"]); // tanggal bank tanpa nominal
      await c.query(ins, [s.store, "P4", "2026-11-25T00:00:00Z", "2026-11-26T00:00:00Z", 10, "received"]);
      await expectPgError(c, "23505", ins, [s.store, "P4", "2026-11-25T00:00:00Z", "2026-11-26T00:00:00Z", 10, "received"]);
    });
  });

  it("snapshot saldo append-only dan unik per koneksi dan waktu", async () => {
    await rolledBack(url, async (c) => {
      const a = (await one<{ id: string; store_id: string }>(c, "select c.id, c.store_id from connections c join stores s on s.id = c.store_id where s.code = 'store-demo' and c.provider = 'scalev'"));
      const ins = "insert into balance_snapshots (store_id, connection_id, as_of, available) values ($1, $2, '2026-12-20T00:00:00Z', 5)";
      await c.query(ins, [a.store_id, a.id]);
      await expectPgError(c, "23505", ins, [a.store_id, a.id]);
      await expectPgError(c, "55000", "update balance_snapshots set available = 1 where connection_id = $1", [a.id]);
      const b = (await one<{ id: string }>(c, "select c.id from connections c join stores s on s.id = c.store_id where s.code = 'store-b' and c.provider = 'scalev'")).id;
      await expectPgError(c, "23503", ins, [a.store_id, b]); // koneksi toko lain
    });
  });
});

describe("refund: alokasi per item", () => {
  it("jumlah baris = nilai refund; total per item tidak melebihi line_net; pemulihan HPP tidak melebihi HPP item", async () => {
    await rolledBack(url, async (c) => {
      const s = await buildScenario(c);
      await addRefundB(c, s);
      await c.query("set constraints all immediate"); // refund B penuh: lolos
      // refund kedua atas item yang sama melampaui line_net
      const r2 = (await one<{ id: string }>(c, "insert into refunds (store_id, order_id, external_ref, amount, status) values ($1, $2, 'RF-2', 100, 'pending') returning id", [s.store, s.o1.id])).id;
      await expectPgError(c, "23514", "insert into refund_lines (store_id, order_id, refund_id, item_id, amount) values ($1, $2, $3, $4, 100)", [s.store, s.o1.id, r2, s.o1.itemB]); // total 75.550 > 75.450
    });
    await rolledBack(url, async (c) => {
      const s = await buildScenario(c);
      const r = (await one<{ id: string }>(c, "insert into refunds (store_id, order_id, external_ref, amount, status) values ($1, $2, 'RF-3', 1000, 'pending') returning id", [s.store, s.o1.id])).id;
      await c.query("insert into refund_lines (store_id, order_id, refund_id, item_id, amount) values ($1, $2, $3, $4, 900)", [s.store, s.o1.id, r, s.o1.itemA]);
      await expect(c.query("set constraints all immediate")).rejects.toThrow(/jumlah baris alokasi/); // 900 ≠ 1000
    });
    await rolledBack(url, async (c) => {
      const s = await buildScenario(c);
      const r = (await one<{ id: string }>(c, "insert into refunds (store_id, order_id, external_ref, amount, status) values ($1, $2, 'RF-4', 1000, 'pending') returning id", [s.store, s.o1.id])).id;
      await c.query("insert into refund_lines (store_id, order_id, refund_id, item_id, amount, cost_reversed) values ($1, $2, $3, $4, 1000, 12001)", [s.store, s.o1.id, r, s.o1.itemA]);
      await expect(c.query("set constraints all immediate")).rejects.toThrow(/pembalikan HPP/);
    });
  });
});

describe("monthly_plans (rencana target berversi)", () => {
  const ins = "insert into monthly_plans (store_id, month, revenue_goal, version, day_weights, spend_limit) values ($1, $2, 1000000, $3, $4::jsonb, $5)";
  const even31 = JSON.stringify([...Array(30).fill(322), 340]);

  it("bulan tanggal 1; target positif; satu versi per bulan; append-only", async () => {
    await rolledBack(url, async (c) => {
      const s = await buildScenario(c);
      await expectPgError(c, "23514", ins, [s.store, "2026-12-15", 1, null, null]);
      await expectPgError(c, "23514", "insert into monthly_plans (store_id, month, revenue_goal, version) values ($1, '2026-12-01', 0, 1)", [s.store]);
      await expectPgError(c, "23514", ins, [s.store, "2026-12-01", 0, null, null]); // versi < 1
      await c.query(ins, [s.store, "2026-12-01", 1, null, 5_000_000]);
      await expectPgError(c, "23505", ins, [s.store, "2026-12-01", 1, null, null]);
      await c.query(ins, [s.store, "2026-12-01", 2, null, null]);
      await expectPgError(c, "55000", "update monthly_plans set revenue_goal = 5 where store_id = $1", [s.store]);
      await expectPgError(c, "55000", "delete from monthly_plans where store_id = $1", [s.store]);
    });
  });

  it("cakupan global (store_id kosong): NULL diperlakukan sama pada kunci versi", async () => {
    await rolledBack(url, async (c) => {
      const g = "insert into monthly_plans (store_id, month, revenue_goal, version) values (null, '2027-01-01', 1000, $1)";
      await c.query(g, [1]);
      await expectPgError(c, "23505", g, [1]);
      await c.query(g, [2]);
    });
  });

  it("bobot harian: panjang sesuai bulan, bilangan bulat, jumlah tepat 10000", async () => {
    await rolledBack(url, async (c) => {
      const s = await buildScenario(c);
      await c.query(ins, [s.store, "2026-12-01", 1, even31, null]); // 31 hari
      const bad = (w: unknown, v: number) => expectPgError(c, "23514", ins, [s.store, "2027-02-01", v, JSON.stringify(w), null]);
      await bad(Array(31).fill(322), 1); // panjang salah untuk Februari 2027 (28 hari)
      await bad(Array(28).fill(357), 2); // jumlah 9996
      await bad([...Array(27).fill(0), 10_001], 3);
      await bad([...Array(27).fill(0), "10000"], 4);
      await bad({ a: 1 }, 5);
      await c.query(ins, [s.store, "2027-02-01", 6, JSON.stringify([...Array(27).fill(357), 361]), null]); // 27×357 + 361 = 10000
    });
  });
});
