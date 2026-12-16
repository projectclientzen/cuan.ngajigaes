// Pembangun payload sintetis Scalev untuk tes dan alat replay. Tidak ada data pelanggan asli.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

export type Json = Record<string, unknown>;

/** Muat fixture JSON, ganti {{ORDER}} dan {{EVENT}}, lalu terapkan patch dangkal pada amplop (dan data bila `data`). */
export function loadFixture(name: string, vars: { order: string; event: string }, patch: { envelope?: Json; data?: Json } = {}): Json {
  const raw = readFileSync(resolve(here, `${name}.json`), "utf8").replaceAll("{{ORDER}}", vars.order).replaceAll("{{EVENT}}", vars.event);
  const obj = JSON.parse(raw) as Json;
  if (patch.envelope) Object.assign(obj, patch.envelope);
  if (patch.data) Object.assign(obj.data as Json, patch.data);
  return obj;
}

export const bytes = (o: unknown): Buffer => Buffer.from(JSON.stringify(o), "utf8");

export interface SynthOrder {
  order: string;
  /** Hari dalam Desember 2026 (1-28) dan jam WIB untuk variasi. */
  day: number;
  hour: number;
  variants?: [string, number][]; // [variantId, net]
}

const wib = (day: number, hour: number, minute = 0) =>
  `2026-12-${String(day).padStart(2, "0")}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00+07:00`;

/** Urutan event sintetis satu order: created -> paid -> settled. `variantBase` memilih varian yang ada di product_map. */
export function orderLifecycle(o: SynthOrder, eventPrefix: string): { name: string; body: Json }[] {
  const variants = o.variants ?? [["0", 100000]];
  const net = variants.reduce((a, v) => a + v[1], 0);
  const items = variants.map(([variantId, n], i) => ({ line_id: `L${i + 1}`, variant_id: variantId, quantity: 1, net: n }));
  const created = wib(o.day, o.hour);
  const paid = wib(o.day, o.hour, 5);
  const settled = wib(Math.min(o.day + 2, 28), o.hour);
  const base = { order_id: o.order, created_at: created, goods_net: net, invoice_total: net + 10000, customer: { id: `C-${o.order}`, name: "Pelanggan Replay" }, items };
  return [
    { name: "created", body: { event: "order.created", unique_id: `${eventPrefix}-${o.order}-created`, created_at: created, data: { ...base, order_status: "pending", payment_status: "pending" } } },
    {
      name: "paid",
      body: { event: "payment.received", unique_id: `${eventPrefix}-${o.order}-paid`, created_at: paid,
        data: { ...base, order_status: "confirmed", payment_status: "paid", paid_at: paid, payment: { id: `PAY-${o.order}`, amount: net + 10000, method: "va_simulasi", status: "paid", paid_at: paid } } },
    },
    {
      name: "settled",
      body: { event: "payment.received", unique_id: `${eventPrefix}-${o.order}-settled`, created_at: settled,
        data: { order_id: o.order, payment_status: "settled", settled_at: settled, payment: { id: `PAY-${o.order}`, amount: net + 10000, status: "settled", settled_at: settled } } },
    },
  ];
}
