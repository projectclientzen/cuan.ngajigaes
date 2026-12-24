// Parser UTM/klik dan gambar katalog. Bentuk payload nyata belum terbukti, jadi beberapa bentuk diuji.
import { describe, expect, it } from "vitest";
import { ambilKatalog, gambarPertama } from "../../src/server/scalev/catalog";
import { attributionKeys, mergeAttribution, normalizeOrderData, parseAttribution } from "../../src/server/scalev/payload";

const FBC = "fb.1.1766000000000.AbCd-123_x";

describe("parseAttribution", () => {
  it("UTM di tingkat atas", () => {
    expect(parseAttribution({ utm_source: "facebook", utm_medium: "paid_social", utm_content: "1202" })).toEqual({
      utm: { utm_source: "facebook", utm_medium: "paid_social", utm_content: "1202" },
      click: null,
    });
  });

  it("objek bersarang: utm dengan nama pendek, attribution.utm, tracking, metadata", () => {
    expect(parseAttribution({ utm: { source: "ig", content: 1202 } })?.utm).toEqual({ utm_source: "ig", utm_content: "1202" });
    expect(parseAttribution({ attribution: { utm: { medium: "cpc" } } })?.utm).toEqual({ utm_medium: "cpc" });
    expect(parseAttribution({ tracking: { utm_term: "55", source: "bukan-utm" } })?.utm).toEqual({ utm_term: "55" });
    expect(parseAttribution({ metadata: { utm_id: "77" } })?.utm).toEqual({ utm_id: "77" });
  });

  it("_fbc memberi klik berwaktu; fbclid tanpa waktu tidak", () => {
    expect(parseAttribution({ metadata: { _fbc: FBC } })?.click).toEqual({ ref: FBC, at: new Date(1766000000000) });
    // fbclid disimpan untuk audit, tetapi bukan klik.
    expect(parseAttribution({ fbclid: "AbCd" })).toEqual({ utm: {}, click: null, fbclid: "AbCd" });
    expect(parseAttribution({ fbc: "bukan-cookie" })).toBeNull();
  });

  it("UTM dan fbclid dari query event_source_url (bentuk webhook nyata); bidang eksplisit menang", () => {
    const url = "https://toko.example/checkout?utm_source=FacebookAds&utm_medium=Instagram_Reels&utm_content=Kajian+Sore+%7C+A%20%2B%20B&fbclid=IwAR-x";
    expect(parseAttribution({ metadata: { event_source_url: url } })).toEqual({
      utm: { utm_source: "FacebookAds", utm_medium: "Instagram_Reels", utm_content: "Kajian Sore | A + B" },
      utmUrl: ["utm_content", "utm_medium", "utm_source"],
      click: null,
      fbclid: "IwAR-x",
    });
    expect(parseAttribution({ event_source_url: url, metadata: { utm_content: "eksplisit" } })?.utm.utm_content).toBe("eksplisit");
    expect(parseAttribution({ metadata: { event_source_url: "bukan url" } })).toBeNull();
    expect(parseAttribution({ metadata: { event_source_url: "https://toko.example/p" } })).toBeNull();
  });

  it("gabungan: bidang detail menang atas URL, urutan kedatangan tidak berpengaruh", () => {
    const url = parseAttribution({ metadata: { event_source_url: "https://toko.example/?utm_content=dari-url&utm_term=7" } })!;
    const detail = parseAttribution({ metadata: { utm_content: "dari-detail", fbc: FBC } })!;
    for (const g of [mergeAttribution(url, detail), mergeAttribution(detail, url)]) {
      expect(g).toEqual({ utm: { utm_content: "dari-detail", utm_term: "7" }, utmUrl: ["utm_term"], click: { ref: FBC, at: new Date(1766000000000) } });
    }
    expect(mergeAttribution(url, null)).toBe(url);
  });

  it("karakter yang ditolak basis data dibuang, order tidak terkarantina", () => {
    expect(parseAttribution({ metadata: { event_source_url: "https://toko.example/?utm_content=a%00b" } })?.utm.utm_content).toBe("ab");
    const emoji = "x".repeat(599) + "\u{1F600}";
    expect(parseAttribution({ utm_content: emoji })?.utm.utm_content).toBe("x".repeat(599));
    expect(parseAttribution({ utm_content: "ok \u{1F600}" })?.utm.utm_content).toBe("ok \u{1F600}");
  });

  it("nama iklan ter-encode yang panjang tidak terpotong", () => {
    const nama = encodeURIComponent("Materi Panjang | ".repeat(20).trim());
    expect(nama.length).toBeGreaterThan(200);
    expect(parseAttribution({ utm_content: nama })?.utm.utm_content).toBe(nama);
  });

  it("ID angka yang sudah kehilangan digit ditolak; cacat tidak melempar", () => {
    expect(parseAttribution({ utm_content: 120212345678900123 })).toBeNull();
    expect(parseAttribution({ utm_content: {}, utm: "x", attribution: 3 })).toBeNull();
    const snap = normalizeOrderData({ order_id: "A1", utm_source: ["x"], utm_content: "9" });
    expect(snap.attribution).toEqual({ utm: { utm_content: "9" }, click: null });
  });

  it("nama bidang dilaporkan tanpa nilai", () => {
    expect(attributionKeys({ utm_source: "rahasia", metadata: { _fbc: FBC }, customer: { name: "x" } })).toEqual(["utm_source", "metadata._fbc"]);
  });
});

describe("gambar katalog", () => {
  it("https pertama saja, teks atau objek", () => {
    expect(gambarPertama(["http://cdn.scalev.id/a.jpg", { url: "https://cdn.scalev.id/b.jpg" }])).toBe("https://cdn.scalev.id/b.jpg");
    expect(gambarPertama("javascript:alert(1)")).toBeNull();
    expect(gambarPertama(["https://u:p@cdn.scalev.id/a.jpg"])).toBeNull();
    expect(gambarPertama(undefined)).toBeNull();
  });

  it("varian didahulukan, lalu produk", async () => {
    const body = { data: [{ id: 1, name: "P", images: ["https://cdn.scalev.id/p.jpg"], variants: [{ id: 10, images: [{ src: "https://cdn.scalev.id/v.jpg" }] }, { id: 11 }] }], next_cursor: null };
    const v = await ambilKatalog({ listProducts: async () => body, getProduct: async () => null }, null);
    expect(v.map((x) => x.gambar)).toEqual(["https://cdn.scalev.id/v.jpg", "https://cdn.scalev.id/p.jpg"]);
  });
});
