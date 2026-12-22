import { z } from "zod";
import { adApiId, parseAdId } from "@/domain/ads";
import { money, type ResolvedPeriod } from "@/domain/metrics";
import { contactLabel, filterOrders, identityFor, isOrderId, paginate, statusOf, syntheticPaidAt, type ContactIdentity, type OrderFilter } from "@/domain/orders";
import type { OrderDetail, OrderListResponse, OrderRow } from "@/types/api";
import { ctxCan, errorJson, json, type AuthContext } from "./auth";
import { buildEnvelope, loadContext, type Dataset } from "./dataset";
import { parsePeriod, unprocessable, zodMessage, type Parsed } from "./params";

const filterSchema = z.object({
  status: z.enum(["paid", "pending", "all"]).default("all"),
  product: z.string().regex(/^product-\d+$/, "product harus berformat product-0").optional(),
  ad: z.string().regex(/^AD-\d{3}$/, "ad harus berformat AD-001").optional(),
  attributed: z.enum(["yes", "no"]).optional(),
  q: z.string().trim().max(100).optional(),
  sort: z.enum(["date_desc", "date_asc", "amount_desc"]).default("date_desc"),
});

const pageSchema = z.object({
  cursor: z.string().regex(/^\d{1,9}$/, "cursor tidak valid").optional(),
  limit: z.coerce.number().int().min(1).max(100).default(10),
});

export interface OrderQuery {
  period: ResolvedPeriod;
  filter: OrderFilter;
  /** Filter efektif untuk dikembalikan ke klien. */
  echo: Record<string, string>;
}

/** Dipakai bersama oleh GET /orders dan ekspor, supaya cakupan identik. */
export function parseOrderQuery(input: Record<string, unknown>): Parsed<OrderQuery> {
  const period = parsePeriod(input);
  if (!period.ok) return period;
  const f = filterSchema.safeParse(input);
  if (!f.success) return { ok: false, response: unprocessable(zodMessage(f.error)) };
  const v = f.data;
  const adIndex = v.ad ? parseAdId(v.ad) : null;
  const filter: OrderFilter = {
    from: period.value.range.from,
    to: period.value.range.to,
    status: v.status,
    product: v.product ? Number(v.product.slice(8)) : undefined,
    // Iklan tak dikenal → tidak cocok dengan order mana pun (bukan error).
    ad: v.ad ? (adIndex === null ? -1 : adIndex) : undefined,
    attributed: v.attributed,
    q: v.q || undefined,
    sort: v.sort,
  };
  const echo: Record<string, string> = { status: v.status, sort: v.sort };
  if (v.product) echo.product = v.product;
  if (v.ad) echo.ad = v.ad;
  if (v.attributed) echo.attributed = v.attributed;
  if (v.q) echo.q = v.q;
  return { ok: true, value: { period: period.value, filter, echo } };
}

export const identityOf = (ctx: AuthContext): ContactIdentity =>
  identityFor({ full: ctxCan(ctx, "orders.contact.read"), masked: ctxCan(ctx, "orders.contact.masked") });

function toRow(ds: Dataset, o: Dataset["orders"][number], identity: ContactIdentity): OrderRow {
  const name = ds.contactById.get(o.contact)?.name ?? "";
  return {
    id: o.id,
    date: o.date,
    status: statusOf(o.status),
    product_id: `product-${o.product}`,
    product_name: ds.productById.get(o.product)?.name ?? "",
    amount: money(o.amount),
    contact_label: contactLabel(name, identity),
    ad_id: o.ad === null ? null : adApiId(o.ad),
  };
}

/** Seluruh order terfilter (terurut), sesuai izin identitas. Nama pelanggan hanya dicari bila identitas penuh. */
export function selectOrders(ctx: AuthContext, ds: Dataset, filter: OrderFilter) {
  const identity = identityOf(ctx);
  const hay = (o: Dataset["orders"][number]) =>
    [o.id, ds.productById.get(o.product)?.name ?? "", identity === "full" ? (ds.contactById.get(o.contact)?.name ?? "") : ""].join("\n");
  // filter.ad = indeks iklan (AD-001 → 0); order menyimpan ID internal iklan.
  const f = filter.ad === undefined ? filter : { ...filter, ad: ds.ads[filter.ad]?.id ?? -1 };
  const list = filterOrders(ds.orders, f, hay);
  const paidRevenue = list.reduce((s, o) => (o.status === "Lunas" ? s + o.amount : s), 0);
  // Baris respons dibuat oleh pemanggil: daftar hanya memetakan satu halaman, ekspor memetakan semuanya.
  return { list, toRows: (part: typeof list) => part.map((o) => toRow(ds, o, identity)), paidRevenue };
}

const adIdOf = (ds: Dataset, internal: number) => ds.ads.findIndex((a) => a.id === internal);

export async function listOrders(ctx: AuthContext, sp: Record<string, string>): Promise<Response> {
  const q = parseOrderQuery(sp);
  if (!q.ok) return q.response;
  const pg = pageSchema.safeParse(sp);
  if (!pg.success) return unprocessable(zodMessage(pg.error));
  const { ds, st } = await loadContext(ctx);
  const sel = selectOrders(ctx, ds, q.value.filter);
  const offset = Number(pg.data.cursor ?? 0);
  const page = paginate(sel.list, offset, pg.data.limit);
  const rows = sel.toRows(page.rows);
  const next = page.next;
  const body: OrderListResponse = {
    ...buildEnvelope(ctx, ds, st, { from: q.value.period.from, to: q.value.period.to, ...q.value.echo }),
    rows,
    total_count: sel.list.length,
    totals: { paid_revenue: money(sel.paidRevenue) },
    page: { cursor: pg.data.cursor ?? null, next_cursor: next, limit: pg.data.limit },
  };
  return json(body);
}

export async function getOrder(ctx: AuthContext, id: string): Promise<Response> {
  if (!isOrderId(id)) return unprocessable("ID order harus berformat NG12345.");
  const { ds, st } = await loadContext(ctx);
  const o = ds.orders.find((x) => x.id === id);
  if (!o) return errorJson(404, "NOT_FOUND", "Order tidak ditemukan.");
  const identity = identityOf(ctx);
  const product = ds.productById.get(o.product);
  const contact = ds.contactById.get(o.contact);
  const ad = o.ad === null ? undefined : ds.adById.get(o.ad);
  const paid = o.status === "Lunas";
  const body: OrderDetail = {
    ...buildEnvelope(ctx, ds, st, { from: o.date, to: o.date }),
    order: { ...toRow(ds, o, identity), paid_at: paid ? syntheticPaidAt(o.date) : null },
    ...(paid ? { paid_at_note: "Waktu bayar sintetis (12.00 WIB pada tanggal order); data simulasi tidak menyimpan jam bayar." } : {}),
    product: { id: `product-${o.product}`, name: product?.name ?? "", kind: product?.kind ?? "", unit_price: money(product?.price ?? 0) },
    contact: contact
      ? {
          id: `contact-${contact.id}`,
          name: contactLabel(contact.name, identity),
          phone: null,
          identity,
          consent: identity === "hidden" ? null : contact.consent,
        }
      : null,
    attribution: ad ? { ad_id: adApiId(adIdOf(ds, ad.id)), ad_name: ad.name, campaign_name: ad.campaign } : null,
  };
  return json(body);
}

