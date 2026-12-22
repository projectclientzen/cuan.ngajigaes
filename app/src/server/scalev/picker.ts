/** Nama untuk pemilih produk: label Scalev dan tanda hilang. Alias tabel wajib `p` (products) dan `m` (product_map). */
export const NAMA_PILIHAN = "p.name || coalesce(' · ' || m.jenis, '') || case when m.missing_at is not null then ' (hilang di Scalev)' else '' end";
