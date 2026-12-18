// A4: penjualan bersih dan biaya variabel nyata per produk (fungsi murni).
import { describe, expect, it } from "vitest";
import { netProductEconomy, type ProductEconomy, type ProductEconomyFacts } from "../../src/domain/produk-ekonomi";

const facts = (over: Partial<ProductEconomyFacts> = {}): ProductEconomyFacts => ({
  paid_orders: 10, gross_revenue: 1_000_000, refund_amount: 0, refund_count: 0, cost_reversed: 0, fee_direct: 0, fee_rows: 0, ...over,
});
const econ = (over: Partial<ProductEconomy> = {}): ProductEconomy => ({
  products: new Map(), fee_unlinked: 0, fee_unlinked_rows: 0, store_gross_revenue: 4_000_000, store_paid_orders: 40, ...over,
});

describe("netProductEconomy", () => {
  it("biaya terikat order dipakai apa adanya, bukan tarif tetap", () => {
    const n = netProductEconomy(facts({ fee_direct: 31_250, fee_rows: 10 }), econ());
    expect(n).toMatchObject({ feeKnown: true, fee: 31_250, feeAllocated: 0, refundAmount: 0, costReversed: 0 });
  });

  it("refund dan HPP pulih diteruskan", () => {
    const n = netProductEconomy(facts({ refund_amount: 200_000, refund_count: 2, cost_reversed: 24_000, fee_direct: 25_000, fee_rows: 10 }), econ());
    expect(n).toMatchObject({ refundAmount: 200_000, refundCount: 2, costReversed: 24_000, fee: 25_000 });
  });

  it("biaya tanpa order dialokasikan proporsional omzet kotor dan dibulatkan", () => {
    // produk 25% omzet toko: 25% dari Rp100.001 = 25.000,25
    const n = netProductEconomy(facts({ fee_direct: 10_000, fee_rows: 10 }), econ({ fee_unlinked: 100_001, fee_unlinked_rows: 1 }));
    expect(n.feeAllocated).toBe(25_000);
    expect(n.fee).toBe(35_000);
    expect(n.feeKnown).toBe(true);
  });

  it("jumlah alokasi seluruh produk tidak melebihi biaya tanpa order lebih dari pembulatan", () => {
    const e = econ({ fee_unlinked: 100_000, fee_unlinked_rows: 1, store_gross_revenue: 3_000_000 });
    const parts = [1_000_000, 1_000_000, 1_000_000].map((g) => netProductEconomy(facts({ gross_revenue: g, fee_rows: 1 }), e).feeAllocated);
    expect(Math.abs(parts.reduce((a, b) => a + b, 0) - 100_000)).toBeLessThanOrEqual(parts.length);
  });

  it("ada order lunas tetapi tidak ada baris biaya sama sekali: biaya tidak diketahui (tidak ditebak nol)", () => {
    const n = netProductEconomy(facts({ fee_direct: 0, fee_rows: 0 }), econ());
    expect(n.feeKnown).toBe(false);
  });

  it("biaya tanpa order milik toko membuat biaya produk dianggap diketahui", () => {
    expect(netProductEconomy(facts(), econ({ fee_unlinked: 5_000, fee_unlinked_rows: 1 })).feeKnown).toBe(true);
  });

  it("produk tanpa order lunas: biaya diketahui nol", () => {
    expect(netProductEconomy(facts({ paid_orders: 0, gross_revenue: 0 }), econ())).toMatchObject({ feeKnown: true, fee: 0 });
    expect(netProductEconomy(undefined, econ())).toMatchObject({ feeKnown: true, fee: 0, refundAmount: 0 });
  });

  it("omzet toko nol: tidak membagi dengan nol", () => {
    const n = netProductEconomy(facts({ fee_rows: 1 }), econ({ store_gross_revenue: 0, fee_unlinked: 9_000, fee_unlinked_rows: 1 }));
    expect(n.feeAllocated).toBe(0);
  });
});
