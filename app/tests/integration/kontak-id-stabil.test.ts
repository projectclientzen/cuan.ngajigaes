// R-37: pembatasan PIC memakai ID kontak stabil. Kontak yang disisipkan atau dihapus antara penghitungan grant dan
// pembacaan data tidak boleh menggeser cakupan.
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { effectivePermissions } from "@/domain/permissions";
import type { AuthContext } from "@/server/auth";
import { buildStoreGrants } from "@/server/auth-grants";
import { closePool } from "@/server/db/pool";
import { exportCsv } from "@/server/exports";
import { getOrder, listOrders } from "@/server/orders";
import { loadProduk } from "@/server/produk/context";
import type { OrderDetail, OrderListResponse } from "@/types/api";
import { useTestMode } from "./auth-helpers";
import { cloneSeeded, type ScalevCtx } from "./scalev-helpers";

let sc: ScalevCtx;
let pool: Pool;
let store: string;
let pic: string;

const q = async <T>(sql: string, args: unknown[] = []): Promise<T[]> => (await pool.query(sql, args)).rows as T[];

async function picContext(): Promise<AuthContext> {
  const grants = (await buildStoreGrants(pool, pic, store, [{ storeUuid: store, code: "store-demo", name: "Demo", scope: "assigned", productId: null, roles: ["marketing"] }]))!;
  return {
    user: { id: pic, login: "pic", name: "pic", initials: "PC", role: "marketing", roles: ["marketing"] }, role: "marketing", storeId: "store-demo", storeUuid: store, grants,
    permissions: effectivePermissions("marketing", true), simulation: true, sessionId: null, mfaVerifiedAt: null,
  };
}

const ids = async (ctx: AuthContext): Promise<string[]> => {
  const body = (await (await listOrders(ctx, { from: "2026-12-01", to: "2026-12-15", limit: "100" })).json()) as OrderListResponse;
  return body.rows.map((r) => r.id).sort();
};

beforeAll(async () => {
  sc = await cloneSeeded();
  pool = sc.pool;
  useTestMode(sc.url);
  store = sc.demo.storeUuid;
  pic = (await q<{ id: string }>("select id from users where login = 'cs@ngajigaes.test'"))[0]!.id;
  // Dua kontak di tengah urutan yang punya order pada rentang uji.
  await q("update contacts set owner_id = null where store_id = $1", [store]);
  await q(
    `update contacts set owner_id = $2 where id in (
       select c.id from contacts c join orders o on o.contact_id = c.id
        where c.store_id = $1 and o.paid_on between '2026-12-01' and '2026-12-15'
        group by c.id order by length(coalesce(c.external_id, '')) desc, c.external_id desc limit 2)`,
    [store, pic],
  );
}, 120_000);

afterAll(async () => {
  await closePool();
  await sc.drop();
});

describe("cakupan PIC dan ID kontak stabil", () => {
  it("kontak disisipkan atau dihapus sesudah grant dihitung: PIC tetap hanya melihat kontaknya", async () => {
    const owned = (await q<{ external_id: string }>("select o.external_id from orders o join contacts c on c.id = o.contact_id where c.store_id = $1 and c.owner_id = $2", [store, pic])).map((r) => r.external_id);
    const ctx = await picContext();
    const before = await ids(ctx);
    expect(before.length).toBeGreaterThan(0);
    for (const id of before) expect(owned).toContain(id);

    // Disisipkan di depan urutan (external_id null), seperti kontak manual atau impor.
    await q("insert into contacts (store_id, external_id, display_name, first_seen) values ($1, null, 'Contoh Sisipan', now())", [store]);
    expect(await ids(ctx)).toEqual(before);

    // Hapus data: external_id dikosongkan, kontak pindah ke depan urutan.
    await q("update contacts set external_id = null, display_name = 'Data dihapus', erased_at = now() where id = (select id from contacts where store_id = $1 and owner_id is null and external_id is not null order by external_id desc limit 1)", [store]);
    expect(await ids(ctx)).toEqual(before);

    const foreign = (await q<{ external_id: string }>("select o.external_id from orders o join contacts c on c.id = o.contact_id where c.store_id = $1 and c.owner_id is null and o.paid_on between '2026-12-01' and '2026-12-15'", [store]))[0]!.external_id;
    expect((await getOrder(ctx, foreign)).status).toBe(404);
    const res = await exportCsv(ctx, new Request("http://localhost/api/v1/exports", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: "orders", filters: { from: "2026-12-01", to: "2026-12-15" } }) }));
    expect(res.status).toBe(200);
    const csv = await res.text();
    for (const id of before) expect(csv).toContain(id);
    expect(csv).not.toContain(foreign);
  });

  it("ID kontak di detail order adalah ID kontak di basis data", async () => {
    const ctx = await picContext();
    const order = (await ids(ctx))[0]!;
    const detail = (await (await getOrder(ctx, order)).json()) as OrderDetail;
    const contact = (await q<{ contact_id: string }>("select contact_id from orders where store_id = $1 and external_id = $2", [store, order]))[0]!.contact_id;
    expect(detail.contact?.id).toBe(`contact-${contact}`);
  });
});

describe("cakupan produk dan sinkron katalog", () => {
  it("varian baru di depan urutan sesudah grant dihitung: cakupan produk tidak bergeser", async () => {
    const prod = (await q<{ product_id: string }>("select product_id from product_map where store_id = $1 order by length(coalesce(external_variant_id, '')), external_variant_id offset 2 limit 1", [store]))[0]!.product_id;
    const grants = (await buildStoreGrants(pool, pic, store, [{ storeUuid: store, code: "store-demo", name: "Demo", scope: "product", productId: prod, roles: ["marketing"] }]))!;
    const ctx = { ...(await picContext()), grants };
    const before = await ids(ctx);
    expect(before.length).toBeGreaterThan(0);

    const extra = (await q<{ id: string }>("insert into products (sku, name, price) values ('uji-sisip', 'Uji Sisipan', 1) returning id"))[0]!.id;
    await q("insert into product_map (product_id, store_id, external_variant_id) values ($1, $2, '!')", [extra, store]);
    expect(await ids(ctx)).toEqual(before);
    const p = await loadProduk(ctx);
    expect(p.metas.filter((m) => p.visible.has(m.index)).map((m) => m.key)).toEqual([prod]);
  });
});
