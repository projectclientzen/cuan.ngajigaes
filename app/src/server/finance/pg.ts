// Sumber keuangan PostgreSQL. Setiap kueri dibatasi store_id sesi. Agregasi dilakukan PER ORDER lebih dulu
// (CTE per_order) lalu dijumlah per hari, sehingga order dengan banyak item/refund/alokasi tidak menggandakan nilai.
import { classOfCategory, emptyDay, type DayAgg, type ExpenseCategory, type MissingCost, type OperatingCategory, type VariableCategory } from "@/domain/finance";
import { dayToDate, dateToDay } from "@/domain/metrics";
import type { ProductEconomy } from "@/domain/produk-ekonomi";
import type { IsoDate } from "@/types/api";
import type { AuthContext } from "../auth";
import { audit } from "../audit";
import { appendOutbox } from "../db/outbox";
import type { Pool } from "pg";
import { getPool } from "../db/pool";
import { maybeOne, pgCode, rows, toSafeInt, withTx, type Queryable } from "../db/tx";
import { NAMA_PILIHAN } from "../scalev/picker";
import type { CostRow, CostVersion, ExpenseRow, FinanceSource, FundsView, PayoutRow, ProductCostFacts, TopupRow } from "./source";
import { ensureAggregates } from "./aggregate";
import { COST_RANGES, JOIN_COST, ROW_COST } from "./sql";

const WIB = "Asia/Jakarta";

/** UUID toko sesi. Konteks tanpa UUID (simulasi di atas DB uji) dipetakan dari kode toko, bukan dari input permintaan. */
async function storeOf(ctx: AuthContext, q: Queryable): Promise<string> {
  if (ctx.storeUuid) return ctx.storeUuid;
  const r = await maybeOne<{ id: string }>(q, "select id from stores where code = $1 and status = 'active'", [ctx.storeId]);
  if (!r) throw new Error(`Toko tidak ditemukan: ${ctx.storeId}`);
  return r.id;
}

const iso = (d: Date | null): string | null => (d ? new Date(d.getTime() + 7 * 3_600_000).toISOString().slice(0, 19) + "+07:00" : null);

/** Fee Scalev per order lunas menurut tanggal bayar. Kolom kosong = belum dilaporkan (tertunda bila order dari Scalev). */
const FEE_WHERE = `o.store_id = $1 and o.paid_on between $2::date and $3::date and (o.fee_expected or o.payment_fee is not null or o.scalev_fee is not null)`;

/** Semua tanggal dari `from` sampai `to` inklusif. */
function eachDay(from: IsoDate, to: IsoDate): IsoDate[] {
  const out: IsoDate[] = [];
  for (let d = dateToDay(from); d <= dateToDay(to); d++) out.push(dayToDate(d));
  return out;
}

function expenseFrom(r: {
  id: string;
  booked_on: string;
  cost_class: "variable" | "operating";
  category: ExpenseCategory;
  amount: string;
  source: ExpenseRow["source"];
  external_ref: string | null;
  evidence_ref: string | null;
  note: string | null;
  order_ref: string | null;
  created_by: string | null;
  voided_at: Date | null;
  void_reason: string | null;
}): ExpenseRow {
  return {
    id: r.id,
    booked_on: r.booked_on,
    cost_class: r.cost_class,
    category: r.category,
    amount: toSafeInt(r.amount),
    source: r.source,
    external_ref: r.external_ref,
    evidence_ref: r.evidence_ref,
    note: r.note,
    order_ref: r.order_ref,
    created_by: r.created_by,
    voided: r.voided_at !== null,
    void_reason: r.void_reason,
  };
}

const EXPENSE_SELECT = `select e.id, e.booked_on::text as booked_on, e.cost_class, e.category, e.amount::int8 as amount, e.source,
       e.external_ref, e.evidence_ref, e.note, o.external_id as order_ref, u.display_name as created_by, e.voided_at, e.void_reason
  from expenses e
  left join orders o on o.id = e.order_id
  left join users u on u.id = e.created_by`;

/**
 * `pool` = pool untuk agregat harian. Bawaan: pool proses bila `db` tidak disuntikkan; bila `db` disuntikkan (tes dalam
 * transaksi yang belum di-commit) agregat tidak dipakai dan semua angka dari tabel mentah. `pool: null` mematikannya.
 */
export function createPgFinanceSource(opts: { db?: () => Queryable; pool?: (() => Pool) | null } = {}): FinanceSource {
  const db = (): Queryable => (opts.db ? opts.db() : getPool());
  const aggPool = opts.pool === undefined ? (opts.db ? null : getPool) : opts.pool;
  const aggregatesReady = async (store: string, from: IsoDate, to: IsoDate): Promise<boolean> =>
    aggPool ? ensureAggregates(aggPool(), store, from, to) : false;

  async function versionsOf(q: Queryable, productIds: string[]): Promise<Map<string, CostVersion[]>> {
    const out = new Map<string, CostVersion[]>();
    if (productIds.length === 0) return out;
    const list = await rows<{ id: string; product_id: string; effective_at: Date; unit_cost: string; zero_confirmed: boolean; reason: string | null }>(
      q,
      "select id, product_id, effective_at, unit_cost::int8 as unit_cost, zero_confirmed, reason from cost_versions where product_id = any($1::uuid[]) order by effective_at desc",
      [productIds],
    );
    for (const v of list) {
      const arr = out.get(v.product_id) ?? [];
      arr.push({ id: v.id, effective_at: iso(v.effective_at)!, unit_cost: toSafeInt(v.unit_cost), zero_confirmed: v.zero_confirmed, reason: v.reason });
      out.set(v.product_id, arr);
    }
    return out;
  }

  return {
    async daily(ctx, from, to) {
      const store = await storeOf(ctx, db());
      const q = db();
      const agg = await aggregatesReady(store, from, to);
      const [paid, created, refunds, exps, orderFees] = await Promise.all([
        agg
          ? rows<{ day: string; orders: number; revenue: string; hpp: string; missing: number }>(
              q,
              `select day::text as day, sum(orders)::int as orders, sum(revenue)::int8 as revenue, sum(hpp)::int8 as hpp, sum(missing)::int as missing
                 from agg_sales_daily where store_id = $1 and day between $2::date and $3::date group by day`,
              [store, from, to],
            )
          : rows<{ day: string; orders: number; revenue: string; hpp: string; missing: number }>(
          q,
          // Satu baris per order (per_order), baru kemudian dijumlah per hari: tidak ada fan-out dari order_items.
          `with ord as (
             select o.id, o.paid_on, o.paid_at, o.goods_net
               from orders o
              where o.store_id = $1 and o.paid_on between $2::date and $3::date
           ), ${COST_RANGES}, per_order as (
             select o.id,
                    coalesce(sum(i.qty * ${ROW_COST}) filter (where ${ROW_COST} is not null), 0)::int8 as cost,
                    (count(*) filter (where i.id is not null and ${ROW_COST} is null) + case when count(i.id) = 0 then 1 else 0 end)::int as missing
               from ord o
               left join order_items i on i.order_id = o.id
               ${JOIN_COST}
              group by o.id
           )
           select o.paid_on::text as day, count(*)::int as orders, coalesce(sum(o.goods_net), 0)::int8 as revenue,
                  coalesce(sum(po.cost), 0)::int8 as hpp, coalesce(sum(po.missing), 0)::int as missing
             from ord o join per_order po on po.id = o.id
            group by o.paid_on`,
          [store, from, to],
        ),
        agg
          ? rows<{ day: string; n: number; value: string; pending: number }>(
              q,
              `select day::text as day, created_orders as n, created_value::int8 as value, created_pending as pending
                 from agg_days where store_id = $1 and day between $2::date and $3::date and created_orders > 0`,
              [store, from, to],
            )
          : rows<{ day: string; n: number; value: string; pending: number }>(
          q,
          `select o.ordered_on::text as day, count(*)::int as n, coalesce(sum(o.goods_net), 0)::int8 as value,
                  (count(*) filter (where o.paid_at is null))::int as pending
             from orders o
            where o.store_id = $1 and o.order_status <> 'draft' and o.ordered_on between $2::date and $3::date
            group by o.ordered_on`,
          [store, from, to],
        ),
        rows<{ day: string; n: number; amount: string; rev: string }>(
          q,
          // Refund menurut TANGGAL KONFIRMASI (refunded_at), bukan tanggal order atau bayar. Alokasi per item dijumlah per refund dulu.
          `select ((r.refunded_at at time zone '${WIB}')::date)::text as day, count(*)::int as n, coalesce(sum(r.amount), 0)::int8 as amount,
                  coalesce(sum(rl.rev), 0)::int8 as rev
             from refunds r
             left join (select refund_id, sum(cost_reversed) as rev from refund_lines group by refund_id) rl on rl.refund_id = r.id
            where r.store_id = $1 and r.status = 'confirmed'
              and ((r.refunded_at at time zone '${WIB}')::date) between $2::date and $3::date
            group by 1`,
          [store, from, to],
        ),
        rows<{ day: string; cost_class: "variable" | "operating"; category: ExpenseCategory; amount: string; n: number }>(
          q,
          `select e.booked_on::text as day, e.cost_class, e.category, coalesce(sum(e.amount), 0)::int8 as amount, count(*)::int as n
             from expenses e
            where e.store_id = $1 and e.voided_at is null and e.booked_on between $2::date and $3::date
            group by e.booked_on, e.cost_class, e.category`,
          [store, from, to],
        ),
        rows<{ day: string; pay: string; pay_n: number; scalev: string; scalev_n: number; pending: number }>(
          q,
          `select o.paid_on::text as day, coalesce(sum(o.payment_fee), 0)::int8 as pay, count(o.payment_fee)::int as pay_n,
                  coalesce(sum(o.scalev_fee), 0)::int8 as scalev, count(o.scalev_fee)::int as scalev_n,
                  (count(*) filter (where o.fee_expected and (o.payment_fee is null or o.scalev_fee is null)))::int as pending
             from orders o where ${FEE_WHERE} group by o.paid_on`,
          [store, from, to],
        ),
      ]);

      const byDay = new Map<IsoDate, DayAgg>(eachDay(from, to).map((d) => [d, emptyDay(d)]));
      const at = (d: string): DayAgg | undefined => byDay.get(d);
      for (const r of paid) {
        const d = at(r.day);
        if (!d) continue;
        d.paidOrders = r.orders;
        d.paidRevenue = toSafeInt(r.revenue);
        d.hppGross = toSafeInt(r.hpp);
        d.itemsMissingCost = r.missing;
      }
      for (const r of created) {
        const d = at(r.day);
        if (!d) continue;
        d.createdOrders = r.n;
        d.createdValue = toSafeInt(r.value);
        d.pendingOrders = r.pending;
      }
      for (const r of refunds) {
        const d = at(r.day);
        if (!d) continue;
        d.refundCount = r.n;
        d.refundAmount = toSafeInt(r.amount);
        d.costReversed = toSafeInt(r.rev);
      }
      for (const r of exps) {
        const d = at(r.day);
        if (!d) continue;
        if (r.cost_class === "variable") {
          d.variable[r.category as VariableCategory] = toSafeInt(r.amount);
          d.variableRows += r.n;
        } else {
          d.operating[r.category as OperatingCategory] = toSafeInt(r.amount);
          d.operatingRows += r.n;
        }
      }
      // Sesudah tabel biaya: fee order DITAMBAHKAN ke kategori yang sama, tidak menimpa biaya manual.
      for (const r of orderFees) {
        const d = at(r.day);
        if (!d) continue;
        if (r.pay_n > 0) d.variable.payment_gateway = (d.variable.payment_gateway ?? 0) + toSafeInt(r.pay);
        if (r.scalev_n > 0) d.variable.transaction_fee = (d.variable.transaction_fee ?? 0) + toSafeInt(r.scalev);
        d.variableRows += r.pay_n + r.scalev_n;
        d.feePendingOrders = r.pending;
      }
      return [...byDay.values()];
    },

    async missingCosts(ctx, from, to): Promise<MissingCost[]> {
      const store = await storeOf(ctx, db());
      if (await aggregatesReady(store, from, to)) {
        return rows<{ sku: string; name: string; items: number }>(
          db(),
          `select sku, name, items from (
             select coalesce(p.sku, '(belum terpetakan)') as sku, coalesce(p.name, 'Item tanpa SKU terpetakan') as name, sum(m.items)::int as items
               from agg_missing_daily m
               left join products p on p.id = m.product_id
              where m.store_id = $1 and m.day between $2::date and $3::date and not m.no_item
              group by p.sku, p.name
             union all
             select '(order tanpa item)', 'Order lunas tanpa baris item', sum(m.items)::int
               from agg_missing_daily m
              where m.store_id = $1 and m.day between $2::date and $3::date and m.no_item
             having count(*) > 0
           ) t order by items desc, sku`,
          [store, from, to],
        );
      }
      const r = await rows<{ sku: string; name: string; items: number }>(
        db(),
        `with ${COST_RANGES}
         select sku, name, items from (
           select coalesce(p.sku, '(belum terpetakan)') as sku, coalesce(p.name, 'Item tanpa SKU terpetakan') as name, count(*)::int as items
             from orders o
             join order_items i on i.order_id = o.id
             ${JOIN_COST}
             left join products p on p.id = i.product_id
            where o.store_id = $1 and o.paid_on between $2::date and $3::date and ${ROW_COST} is null
            group by p.sku, p.name
           union all
           select '(order tanpa item)', 'Order lunas tanpa baris item', count(*)::int
             from orders o
            where o.store_id = $1 and o.paid_on between $2::date and $3::date
              and not exists (select 1 from order_items i where i.order_id = o.id)
            having count(*) > 0
         ) t order by items desc, sku`,
        [store, from, to],
      );
      return r;
    },

    async productCosts(ctx, from, to) {
      const store = await storeOf(ctx, db());
      // Urutan katalog sama dengan Repository.getProducts, sehingga indeks di sini = ID produk di API.
      const prods = await rows<{ id: string }>(
        db(),
        `select pm.product_id as id from product_map pm where pm.store_id = $1 order by length(pm.external_variant_id), pm.external_variant_id`,
        [store],
      );
      const agg = await aggregatesReady(store, from, to);
      const [vs, sold] = await Promise.all([
        versionsOf(db(), prods.map((p) => p.id)),
        agg
          ? rows<{ product_id: string | null; cogs: string; missing: number }>(
              db(),
              `select product_id, sum(hpp)::int8 as cogs, sum(missing_items)::int as missing
                 from agg_sales_daily where store_id = $1 and day between $2::date and $3::date group by product_id`,
              [store, from, to],
            )
          : rows<{ product_id: string | null; cogs: string; missing: number }>(
          db(),
          // Per order dulu (satu baris per order), lalu dibebankan ke produk item pertama (urutan external_line),
          // aturan yang sama dengan Repository.getOrders. Tidak ada fan-out dari order_items.
          `with ord as (
             select o.id, o.paid_at from orders o where o.store_id = $1 and o.paid_on between $2::date and $3::date
           ), ${COST_RANGES}, per_order as (
             select o.id,
                    (array_agg(i.product_id order by i.external_line))[1] as product_id,
                    coalesce(sum(i.qty * ${ROW_COST}) filter (where ${ROW_COST} is not null), 0)::int8 as cost,
                    (count(*) filter (where i.id is not null and ${ROW_COST} is null))::int as missing
               from ord o
               left join order_items i on i.order_id = o.id
               ${JOIN_COST}
              group by o.id
           )
           select product_id, coalesce(sum(cost), 0)::int8 as cogs, coalesce(sum(missing), 0)::int as missing from per_order group by product_id`,
          [store, from, to],
        ),
      ]);
      const by = new Map(sold.filter((r) => r.product_id !== null).map((r) => [r.product_id!, r]));
      const out = new Map<number, ProductCostFacts>();
      prods.forEach((p, i) => {
        const r = by.get(p.id);
        out.set(i, { versions: vs.get(p.id) ?? [], cogs: r ? toSafeInt(r.cogs) : 0, missing_items: r?.missing ?? 0 });
      });
      return out;
    },

    async productEconomy(ctx, from, to) {
      const store = await storeOf(ctx, db());
      const prods = await rows<{ id: string }>(
        db(),
        `select pm.product_id as id from product_map pm where pm.store_id = $1 order by length(pm.external_variant_id), pm.external_variant_id`,
        [store],
      );
      const idx = new Map(prods.map((p, i) => [p.id, i]));
      // Setiap order dibebankan ke produk item pertamanya (urutan external_line), sama dengan productCosts dan omzet per produk.
      const FIRST = (orderCol: string) => `(select i0.product_id from order_items i0 where i0.order_id = ${orderCol} order by i0.external_line limit 1)`;
      const agg = await aggregatesReady(store, from, to);
      const [paid, refunds, fees, orderFees] = await Promise.all([
        agg
          ? rows<{ product_id: string | null; n: number; gross: string }>(
              db(),
              `select product_id, sum(orders)::int as n, sum(revenue)::int8 as gross
                 from agg_sales_daily where store_id = $1 and day between $2::date and $3::date group by product_id`,
              [store, from, to],
            )
          : rows<{ product_id: string | null; n: number; gross: string }>(
          db(),
          // Satu join + group by per order, bukan FIRST() per baris order (100 ribu subplan pada 100 ribu order).
          `select product_id, count(*)::int as n, coalesce(sum(goods_net), 0)::int8 as gross
             from (select (array_agg(i.product_id order by i.external_line))[1] as product_id, o.goods_net
                     from orders o left join order_items i on i.order_id = o.id
                    where o.store_id = $1 and o.paid_on between $2::date and $3::date
                    group by o.id) po
            group by 1`,
          [store, from, to],
        ),
        rows<{ product_id: string | null; n: number; amount: string; rev: string }>(
          db(),
          // Refund menurut TANGGAL KONFIRMASI, sama dengan laporan keuangan. Alokasi HPP per refund dijumlah dulu agar tidak berlipat.
          `select ${FIRST("r.order_id")} as product_id, count(*)::int as n, coalesce(sum(r.amount), 0)::int8 as amount,
                  coalesce(sum((select sum(rl.cost_reversed) from refund_lines rl where rl.refund_id = r.id)), 0)::int8 as rev
             from refunds r
            where r.store_id = $1 and r.status = 'confirmed'
              and ((r.refunded_at at time zone '${WIB}')::date) between $2::date and $3::date
            group by 1`,
          [store, from, to],
        ),
        rows<{ product_id: string | null; linked: boolean; n: number; amount: string }>(
          db(),
          `select case when e.order_id is null then null else ${FIRST("e.order_id")} end as product_id, (e.order_id is not null) as linked,
                  count(*)::int as n, coalesce(sum(e.amount), 0)::int8 as amount
             from expenses e
            where e.store_id = $1 and e.voided_at is null and e.cost_class = 'variable' and e.booked_on between $2::date and $3::date
            group by 1, 2`,
          [store, from, to],
        ),
        rows<{ product_id: string | null; n: number; amount: string }>(
          db(),
          `select ${FIRST("o.id")} as product_id, (count(o.payment_fee) + count(o.scalev_fee))::int as n,
                  coalesce(sum(coalesce(o.payment_fee, 0) + coalesce(o.scalev_fee, 0)), 0)::int8 as amount
             from orders o where ${FEE_WHERE} group by 1`,
          [store, from, to],
        ),
      ]);
      const out: ProductEconomy = { products: new Map(), fee_unlinked: 0, fee_unlinked_rows: 0, store_gross_revenue: 0, store_paid_orders: 0 };
      const at = (i: number) => {
        let f = out.products.get(i);
        if (!f) out.products.set(i, (f = { paid_orders: 0, gross_revenue: 0, refund_amount: 0, refund_count: 0, cost_reversed: 0, fee_direct: 0, fee_rows: 0 }));
        return f;
      };
      prods.forEach((_, i) => at(i));
      for (const r of paid) {
        out.store_gross_revenue += toSafeInt(r.gross);
        out.store_paid_orders += r.n;
        const i = r.product_id === null ? undefined : idx.get(r.product_id);
        if (i === undefined) continue;
        const f = at(i);
        f.paid_orders += r.n;
        f.gross_revenue += toSafeInt(r.gross);
      }
      for (const r of refunds) {
        const i = r.product_id === null ? undefined : idx.get(r.product_id);
        if (i === undefined) continue;
        const f = at(i);
        f.refund_amount += toSafeInt(r.amount);
        f.refund_count += r.n;
        f.cost_reversed += toSafeInt(r.rev);
      }
      for (const r of fees) {
        if (!r.linked) {
          out.fee_unlinked += toSafeInt(r.amount);
          out.fee_unlinked_rows += r.n;
          continue;
        }
        const i = r.product_id === null ? undefined : idx.get(r.product_id);
        if (i === undefined) continue;
        const f = at(i);
        f.fee_direct += toSafeInt(r.amount);
        f.fee_rows += r.n;
      }
      for (const r of orderFees) {
        const i = r.product_id === null ? undefined : idx.get(r.product_id);
        if (i === undefined) continue;
        const f = at(i);
        f.fee_direct += toSafeInt(r.amount);
        f.fee_rows += r.n;
      }
      return out;
    },

    async expenses(ctx, q) {
      const store = await storeOf(ctx, db());
      const where = `e.store_id = $1 and e.booked_on between $2::date and $3::date and ($4::text is null or e.cost_class = $4)`;
      const args = [store, q.from, q.to, q.costClass];
      const [list, tot] = await Promise.all([
        rows<Parameters<typeof expenseFrom>[0]>(db(), `${EXPENSE_SELECT} where ${where} order by e.booked_on desc, e.created_at desc, e.id limit $5 offset $6`, [...args, q.limit, q.offset]),
        maybeOne<{ n: number; total: string }>(
          db(),
          `select count(*)::int as n, coalesce(sum(e.amount) filter (where e.voided_at is null), 0)::int8 as total from expenses e where ${where}`,
          args,
        ),
      ]);
      return { rows: list.map(expenseFrom), total: tot?.n ?? 0, sum: toSafeInt(tot?.total ?? "0") };
    },

    async createExpense(ctx, input) {
      const store = await storeOf(ctx, db());
      return withTx(async (tx) => {
        const ins = await maybeOne<{ id: string }>(
          tx,
          `insert into expenses (store_id, cost_class, category, amount, booked_on, source, external_ref, evidence_ref, note, created_by)
           values ($1, $2, $3, $4, $5::date, 'manual', $6, $7, $8, $9)
           on conflict (store_id, external_ref) where external_ref is not null do nothing
           returning id`,
          [store, classOfCategory(input.category), input.category, input.amount, input.booked_on, input.external_ref, input.evidence_ref, input.note, ctx.user.id],
        );
        if (!ins) {
          // Referensi sama: idempoten bila isinya sama, selain itu konflik (satu biaya dicatat sekali).
          const ex = await maybeOne<Parameters<typeof expenseFrom>[0]>(tx, `${EXPENSE_SELECT} where e.store_id = $1 and e.external_ref = $2`, [store, input.external_ref]);
          if (ex && ex.category === input.category && toSafeInt(ex.amount) === input.amount && ex.booked_on === input.booked_on) return { ok: true as const, row: expenseFrom(ex), created: false };
          return { ok: false as const, conflict: true as const };
        }
        const row = await maybeOne<Parameters<typeof expenseFrom>[0]>(tx, `${EXPENSE_SELECT} where e.id = $1`, [ins.id]);
        await audit(tx, { action: "finance.expense.create", entity: "expense", entityId: ins.id, storeUuid: store, actorId: ctx.user.id, after: { category: input.category, amount: input.amount, booked_on: input.booked_on } });
        // Kind "payment" dipakai untuk perubahan arus uang (biaya, pencairan); tidak menambah jenis baru pada change_outbox.
        await appendOutbox(tx, store, "payment", null);
        return { ok: true as const, row: expenseFrom(row!), created: true };
      });
    },

    async voidExpense(ctx, id, reason) {
      const store = await storeOf(ctx, db());
      if (!/^[0-9a-f-]{36}$/i.test(id)) return "not_found";
      return withTx(async (tx) => {
        const cur = await maybeOne<{ voided_at: Date | null }>(tx, "select voided_at from expenses where id = $1 and store_id = $2 for update", [id, store]);
        if (!cur) return "not_found" as const;
        if (cur.voided_at) return "already_voided" as const;
        await tx.query("update expenses set voided_at = now(), voided_by = $3, void_reason = $4 where id = $1 and store_id = $2", [id, store, ctx.user.id, reason]);
        await audit(tx, { action: "finance.expense.void", entity: "expense", entityId: id, storeUuid: store, actorId: ctx.user.id, reason });
        await appendOutbox(tx, store, "payment", null);
        return "ok" as const;
      });
    },

    async costs(ctx) {
      const store = await storeOf(ctx, db());
      const prods = await rows<{ id: string; sku: string; name: string }>(
        db(),
        `select p.id, p.sku, ${NAMA_PILIHAN} as name from product_map m join products p on p.id = m.product_id where m.store_id = $1
          order by length(m.external_variant_id), m.external_variant_id`,
        [store],
      );
      const vs = await versionsOf(db(), prods.map((p) => p.id));
      const now = Date.now();
      return {
        editable: true,
        rows: prods.map<CostRow>((p) => {
          const versions = vs.get(p.id) ?? [];
          // `versions` urut menurun menurut berlaku; HPP berlaku sekarang = yang pertama dengan effective_at <= sekarang.
          const current = versions.find((v) => new Date(v.effective_at).getTime() <= now) ?? null;
          return { product_id: p.id, sku: p.sku, name: p.name, current, versions };
        }),
      };
    },

    async addCost(ctx, input) {
      const store = await storeOf(ctx, db());
      return withTx(async (tx) => {
        const ok = await maybeOne<{ id: string }>(tx, "select product_id as id from product_map where store_id = $1 and product_id = $2", [store, input.product_id]);
        if (!ok) return { ok: false as const, code: "PRODUCT_NOT_FOUND" as const };
        try {
          const ins = await maybeOne<{ id: string; effective_at: Date }>(
            tx,
            `insert into cost_versions (product_id, effective_at, unit_cost, zero_confirmed, reason, approved_by)
             values ($1, ($2::date)::timestamp at time zone '${WIB}', $3, $4, $5, $6)
             returning id, effective_at`,
            [input.product_id, input.effective_on, input.unit_cost, input.zero_confirmed, input.reason, ctx.user.id],
          );
          await audit(tx, {
            action: "finance.cost.add",
            entity: "cost_version",
            entityId: ins!.id,
            storeUuid: store,
            actorId: ctx.user.id,
            reason: input.reason,
            after: { product_id: input.product_id, unit_cost: input.unit_cost, effective_on: input.effective_on, zero_confirmed: input.zero_confirmed },
          });
          await appendOutbox(tx, store, "product", input.product_id);
          return {
            ok: true as const,
            version: { id: ins!.id, effective_at: iso(ins!.effective_at)!, unit_cost: input.unit_cost, zero_confirmed: input.zero_confirmed, reason: input.reason },
          };
        } catch (e) {
          if (pgCode(e) === "23505") return { ok: false as const, code: "DUPLICATE_VERSION" as const };
          throw e;
        }
      });
    },

    async topups(ctx, from, to) {
      const store = await storeOf(ctx, db());
      const r = await rows<{ id: string; transferred_on: string; amount: string; external_ref: string | null; note: string | null }>(
        db(),
        `select id, transferred_on::text as transferred_on, amount::int8 as amount, external_ref, note
           from fund_transfers where store_id = $1 and kind = 'ad_topup' and transferred_on between $2::date and $3::date
          order by transferred_on desc, created_at desc`,
        [store, from, to],
      );
      const list = r.map<TopupRow>((x) => ({ id: x.id, transferred_on: x.transferred_on, amount: toSafeInt(x.amount), external_ref: x.external_ref, note: x.note }));
      return { total: list.reduce((a, b) => a + b.amount, 0), rows: list };
    },

    async funds(ctx, from, to): Promise<FundsView> {
      const store = await storeOf(ctx, db());
      const q = db();
      const [pay, bal, pos] = await Promise.all([
        maybeOne<{ paid: string; settled: string }>(
          q,
          `select coalesce(sum(p.amount), 0)::int8 as paid, coalesce(sum(p.amount) filter (where p.settled_at is not null), 0)::int8 as settled
             from payments p
            where p.store_id = $1 and p.paid_at is not null and ((p.paid_at at time zone '${WIB}')::date) between $2::date and $3::date`,
          [store, from, to],
        ),
        rows<{ provider: string; as_of: Date; available: string; pending: string }>(
          q,
          // Snapshot terbaru per koneksi. Tidak pernah dijumlahkan antar waktu.
          `select distinct on (b.connection_id) c.provider, b.as_of, b.available::int8 as available, b.pending::int8 as pending
             from balance_snapshots b join connections c on c.id = b.connection_id
            where b.store_id = $1 order by b.connection_id, b.as_of desc`,
          [store],
        ),
        rows<{
          id: string; external_ref: string; status: PayoutRow["status"]; requested_at: Date; transferred_at: Date | null; bank_received_at: Date | null;
          amount_net: string; bank_amount: string | null; gross: string; deductions: string; n: number;
          r_outcome: PayoutRow["reconciliation"] extends infer R ? (R extends { outcome: infer O } ? O : never) | null : never; r_reason: string | null; r_at: Date | null;
        }>(
          q,
          `select po.id, po.external_ref, po.status, po.requested_at, po.transferred_at, po.bank_received_at, po.amount_net::int8 as amount_net, po.bank_amount::int8 as bank_amount,
                  coalesce(l.gross, 0)::int8 as gross, coalesce(l.deductions, 0)::int8 as deductions, coalesce(l.n, 0)::int as n,
                  rc.outcome as r_outcome, rc.reason as r_reason, rc.checked_at as r_at
             from payouts po
             left join (select payout_id, sum(amount_signed) filter (where amount_signed > 0) as gross,
                               sum(-amount_signed) filter (where amount_signed < 0) as deductions, count(*) as n
                          from payout_lines group by payout_id) l on l.payout_id = po.id
             left join lateral (select outcome, reason, checked_at from payout_reconciliations r where r.payout_id = po.id order by checked_at desc, id limit 1) rc on true
            where po.store_id = $1 and ((po.requested_at at time zone '${WIB}')::date) between $2::date and $3::date
            order by po.requested_at desc, po.id`,
          [store, from, to],
        ),
      ]);
      const payouts = pos.map<PayoutRow>((p) => {
        const net = toSafeInt(p.amount_net);
        const bank = p.bank_amount === null ? null : toSafeInt(p.bank_amount);
        return {
          id: p.id,
          external_ref: p.external_ref,
          status: p.status,
          requested_at: iso(p.requested_at)!,
          transferred_at: iso(p.transferred_at),
          bank_received_at: iso(p.bank_received_at),
          gross: toSafeInt(p.gross),
          deductions: toSafeInt(p.deductions),
          net,
          bank_amount: bank,
          difference: bank === null ? null : net - bank,
          lines: p.n,
          reconciliation: p.r_outcome && p.r_reason && p.r_at ? { outcome: p.r_outcome, reason: p.r_reason, checked_at: iso(p.r_at)! } : null,
        };
      });
      const paid = toSafeInt(pay?.paid ?? "0");
      const settled = toSafeInt(pay?.settled ?? "0");
      const sumOf = (f: (p: PayoutRow) => boolean, v: (p: PayoutRow) => number) => payouts.filter(f).reduce((a, p) => a + v(p), 0);
      return {
        paid,
        settled,
        unsettled: paid - settled,
        balances: bal.map((b) => ({ provider: b.provider, as_of: iso(b.as_of)!, available: toSafeInt(b.available), pending: toSafeInt(b.pending) })),
        requested: sumOf((p) => p.status === "requested" || p.status === "processing", (p) => p.net),
        in_transit: sumOf((p) => p.status === "transferred", (p) => p.net),
        bank_received: sumOf((p) => p.status === "received", (p) => p.bank_amount ?? 0),
        difference: sumOf((p) => p.status === "received", (p) => p.difference ?? 0),
        payouts,
      };
    },

    async reconcile(ctx, payoutId, input) {
      const store = await storeOf(ctx, db());
      if (!/^[0-9a-f-]{36}$/i.test(payoutId)) return { ok: false, code: "NOT_FOUND" };
      return withTx(async (tx) => {
        const p = await maybeOne<{ amount_net: string; bank_amount: string | null; status: string }>(
          tx,
          "select amount_net::int8 as amount_net, bank_amount::int8 as bank_amount, status from payouts where id = $1 and store_id = $2 for update",
          [payoutId, store],
        );
        if (!p) return { ok: false as const, code: "NOT_FOUND" as const };
        if (p.status !== "received" || p.bank_amount === null) return { ok: false as const, code: "NOT_RECEIVED" as const };
        const diff = toSafeInt(p.amount_net) - toSafeInt(p.bank_amount);
        if ((input.outcome === "matched") !== (diff === 0)) return { ok: false as const, code: "OUTCOME_MISMATCH" as const, difference: diff };
        await tx.query(
          "insert into payout_reconciliations (store_id, payout_id, outcome, difference, reason, evidence_ref, checked_by) values ($1, $2, $3, $4, $5, $6, $7)",
          [store, payoutId, input.outcome, diff, input.reason, input.evidence_ref, ctx.user.id],
        );
        await audit(tx, { action: "finance.payout.reconcile", entity: "payout", entityId: payoutId, storeUuid: store, actorId: ctx.user.id, reason: input.reason, after: { outcome: input.outcome, difference: diff } });
        await appendOutbox(tx, store, "payment", null);
        return { ok: true as const, difference: diff };
      });
    },
  };
}
