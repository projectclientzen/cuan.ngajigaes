// Ekonomi per produk dari keuangan (A4): penjualan bersih setelah refund dan biaya variabel nyata per produk.
// Murni. Aturan pembebanan sama dengan omzet dan HPP per produk: setiap order dibebankan seluruhnya ke produk item pertamanya.
// Refund menurut TANGGAL KONFIRMASI (sama dengan laporan keuangan). Biaya variabel menurut tanggal pembukuan (booked_on).

export interface ProductEconomyFacts {
  /** Order lunas pada rentang yang dibebankan ke produk. */
  paid_orders: number;
  /** goods_net order lunas pada rentang. */
  gross_revenue: number;
  /** Refund terkonfirmasi pada rentang (tanggal konfirmasi) atas order produk ini, termasuk order dari sebelum rentang. */
  refund_amount: number;
  refund_count: number;
  /** HPP yang pulih karena refund tersebut (baris alokasi refund). */
  cost_reversed: number;
  /** Biaya variabel (tidak batal) yang terikat order produk ini, menurut tanggal pembukuan pada rentang. */
  fee_direct: number;
  fee_rows: number;
}

export interface ProductEconomy {
  /** Kunci: indeks produk pada dataset (urutan katalog toko). */
  products: Map<number, ProductEconomyFacts>;
  /** Biaya variabel tanpa order pada rentang (mis. potongan penyedia per hari). Dialokasikan proporsional omzet. */
  fee_unlinked: number;
  fee_unlinked_rows: number;
  /** Omzet seluruh order lunas toko pada rentang, termasuk produk yang tidak terpetakan. Penyebut alokasi. */
  store_gross_revenue: number;
  store_paid_orders: number;
}

export interface NetProductEconomy {
  /** false = ada order lunas tetapi tidak ada satu pun biaya variabel tercatat untuk produk ini: jangan menebak nol. */
  feeKnown: boolean;
  /** Biaya variabel produk: langsung + bagian alokasi dari biaya tanpa order. */
  fee: number;
  feeAllocated: number;
  refundAmount: number;
  refundCount: number;
  costReversed: number;
}

const ZERO: ProductEconomyFacts = { paid_orders: 0, gross_revenue: 0, refund_amount: 0, refund_count: 0, cost_reversed: 0, fee_direct: 0, fee_rows: 0 };

export function netProductEconomy(f: ProductEconomyFacts | undefined, e: ProductEconomy): NetProductEconomy {
  const x = f ?? ZERO;
  const allocated = e.store_gross_revenue > 0 ? Math.round(e.fee_unlinked * (x.gross_revenue / e.store_gross_revenue)) : 0;
  return {
    feeKnown: x.paid_orders === 0 || x.fee_rows > 0 || e.fee_unlinked_rows > 0,
    fee: x.fee_direct + allocated,
    feeAllocated: allocated,
    refundAmount: x.refund_amount,
    refundCount: x.refund_count,
    costReversed: x.cost_reversed,
  };
}
