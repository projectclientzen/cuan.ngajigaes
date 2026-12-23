// Pengurai katalog Scalev dan klien baca katalog terhadap server HTTP tiruan di 127.0.0.1 (tanpa jaringan luar, data sintetis).
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ambilKatalog, bentuk, jenisDari, katalogSintetis, uraiHalaman } from "../../src/server/scalev/catalog";
import { HttpScalevReadClient } from "../../src/server/scalev/read-client";

type Balasan = { status?: number; body?: unknown };
let server: Server;
let port = 0;
let jawab: (path: string, q: URLSearchParams) => Balasan = () => ({});
const diminta: string[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    const u = new URL(req.url!, "http://127.0.0.1");
    diminta.push(`${u.pathname}${u.search}`);
    const r = jawab(u.pathname, u.searchParams);
    res.writeHead(r.status ?? 200, { "content-type": "application/json", "retry-after": "0" });
    res.end(JSON.stringify(r.body ?? {}));
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => void server.close());

const client = () =>
  new HttpScalevReadClient({
    baseUrl: `https://127.0.0.1:${port}/v3`,
    apiKey: "kunci-tiruan",
    enabled: true,
    // Klien mewajibkan https; server tiruan memakai http.
    fetchImpl: (u, init) => fetch(String(u).replace("https:", "http:"), init),
  });

const produk = (n: number, extra: object = {}) => ({ id: n, name: `Produk ${n}`, item_type: "digital", variants: [{ id: n * 10, price: "1000.00" }], ...extra });

describe("katalog lewat HTTP tiruan", () => {
  it("menelusuri halaman dengan next_cursor dan mengambil detail bila daftar tanpa varian", async () => {
    diminta.length = 0;
    jawab = (path, q) => {
      if (path === "/v3/products/2") return { body: { data: produk(2, { variants: [{ id: 20, name: "A", price: 5000 }, { id: 21, name: "B", price: null }] }) } };
      if (!q.get("next_cursor")) return { body: { data: [produk(1)], next_cursor: "h2" } };
      return { body: { data: [{ id: 2, name: "Produk 2", item_type: "course" }], next_cursor: null } };
    };
    const v = await ambilKatalog(client(), "77");
    expect(v.map((x) => [x.variantId, x.nama, x.harga, x.jenis])).toEqual([
      ["10", "Produk 1", 1000, "Produk digital"],
      ["20", "Produk 2 · A", 5000, "Produk digital"],
      ["21", "Produk 2 · B", null, "Produk digital"],
    ]);
    expect(diminta[0]).toBe("/v3/products?page_size=25&store_id=77");
    expect(diminta[1]).toContain("next_cursor=h2");
    expect(diminta[2]).toBe("/v3/products/2");
  });

  it("429 dan 5xx diulang terbatas", async () => {
    let n = 0;
    jawab = () => (++n === 1 ? { status: 429 } : n === 2 ? { status: 503 } : { body: { data: [produk(1)], next_cursor: null } });
    expect(await ambilKatalog(client(), null)).toHaveLength(1);
    expect(n).toBe(3);

    n = 0;
    jawab = () => (n++, { status: 500 });
    await expect(ambilKatalog(client(), null)).rejects.toThrow(/membalas 500/);
    expect(n).toBe(4);

    n = 0;
    jawab = () => (n++, { status: 403 });
    await expect(ambilKatalog(client(), null)).rejects.toThrow(/membalas 403/);
    expect(n).toBe(1);
  });

  it("4xx menyertakan kunci galat Scalev tanpa token, PII atau badan mentah", async () => {
    jawab = () => ({ status: 400, body: { code: 400, error: "Bad Request", message: "invalid store_id 'x-9' for budi@contoh.id kunci-tiruan", customer: { name: "Nama Pelanggan" } } });
    const e = (await ambilKatalog(client(), "77").catch((x: Error) => x)) as Error;
    expect(e.message).toBe("API baca Scalev membalas 400. code=400; error=Bad Request; message=invalid store_id <nilai> for <email> <token>");

    jawab = () => ({ status: 400, body: { errors: { store_id: ["is invalid"] }, pad: "x" } });
    await expect(ambilKatalog(client(), "77")).rejects.toThrow("errors.store_id=is invalid");
    jawab = () => ({ status: 422, body: { message: "a ".repeat(500) } });
    expect(((await ambilKatalog(client(), "77").catch((x: Error) => x)) as Error).message.length).toBeLessThanOrEqual("API baca Scalev membalas 422. ".length + 200);

    const bukanJson = new HttpScalevReadClient({ baseUrl: "https://x.tiruan/v3", apiKey: "k", enabled: true, fetchImpl: async () => new Response("<html>rahasia</html>", { status: 400 }) });
    await expect(ambilKatalog(bukanJson, "77")).rejects.toThrow("membalas 400. badan bukan JSON, 20 karakter");
  });

  it("store_id di luar pola OpenAPI ditolak sebelum memanggil API, tanpa mencetak nilainya", async () => {
    diminta.length = 0;
    for (const id of ["sim-store-demo", "0", "store_", "77,abc"]) {
      const e = (await ambilKatalog(client(), id, undefined, "stores.external_id toko T1").catch((x: Error) => x)) as Error;
      expect(e.message).toBe("ID toko Scalev tidak valid: harus angka atau diawali store_ (sumber: stores.external_id toko T1)");
    }
    expect(diminta).toEqual([]);
    jawab = () => ({ body: { data: [produk(1)], next_cursor: null } });
    expect(await ambilKatalog(client(), "77,store_Ab9")).toHaveLength(1);
  });

  it("respons tak dikenal ditolak dengan pesan yang menyebut kunci, tanpa nilai", async () => {
    jawab = () => ({ body: { produk_rahasia: "nilai-jangan-bocor" } });
    await expect(ambilKatalog(client(), null)).rejects.toThrow(/daftar produk tidak ditemukan \(kunci: produk_rahasia\)/);
    jawab = () => ({ body: { data: [{ uuid: "x", title: "nilai-jangan-bocor" }] } });
    await expect(ambilKatalog(client(), null)).rejects.toThrow(/produk tanpa id, name/);
    jawab = (path) => (path === "/v3/products" ? { body: { data: [{ id: 1, name: "P" }], next_cursor: null } } : { body: { id: 1, name: "P" } });
    await expect(ambilKatalog(client(), null)).rejects.toThrow(/tanpa variants/);
    jawab = () => ({ body: { data: [produk(1)], next_cursor: "sama" } });
    await expect(ambilKatalog(client(), null)).rejects.toThrow(/kursor halaman berulang/);
  });
});

describe("pengurai", () => {
  it("halaman penuh atau has_more tanpa kursor ditolak, bukan dianggap selesai", () => {
    const penuh = Array.from({ length: 25 }, (_, i) => produk(i + 1));
    expect(() => uraiHalaman({ data: penuh })).toThrow(/kursor/);
    expect(() => uraiHalaman({ data: [produk(1)], has_more: true })).toThrow(/kursor/);
    expect(uraiHalaman({ data: penuh, next_cursor: null }).next).toBeNull();
    expect(uraiHalaman({ data: { results: [1], next_cursor: 5 } })).toEqual({ items: [1], next: "5" });
  });

  it("jenis dari label lebih dulu, lalu item_type", () => {
    expect(jenisDari("digital", "Ebook")).toBe("E-book");
    expect(jenisDari("digital", [{ name: "webinar bulanan" }])).toBe("Webinar");
    expect(jenisDari("course", null)).toBe("E-course");
    expect(jenisDari("physical", [])).toBe("Fisik");
    expect(jenisDari(null, null)).toBeNull();
  });

  it("katalog sintetis melewati pengurai dan bentuk respons tidak memuat nilai", async () => {
    expect((await katalogSintetis()).map((v) => v.variantId)).toEqual(["SIM-V1", "SIM-V2", "SIM-V3", "SIM-V4"]);
    expect(bentuk({ data: [{ id: 1, name: "Rahasia", price: null }] })).toEqual({ data: [{ id: "number", name: "string", price: "null" }] });
  });
});
