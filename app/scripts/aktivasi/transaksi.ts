// Menyatukan layanan domain (yang memanggil withTx sendiri) ke dalam SATU transaksi: selama `fn` berjalan, pool aplikasi
// diganti satu koneksi; BEGIN/COMMIT/ROLLBACK milik layanan diterjemahkan menjadi SAVEPOINT. Hanya untuk skrip CLI satu proses.
import { Client, type Pool } from "pg";

export async function dalamSatuTransaksi<T>(url: string, opsi: { simpan: boolean }, fn: (tx: Client) => Promise<T>): Promise<T> {
  const c = new Client({ connectionString: url, application_name: "ngajigaes-aktivasi" });
  await c.connect();
  let n = 0;
  const tumpuk: string[] = [];
  // Satu koneksi: kueri paralel dari layanan diantrekan.
  let antre: Promise<unknown> = Promise.resolve();
  const satu = (text: string, values?: unknown[]) => {
    const hasil = antre.then(() => c.query(text, values));
    antre = hasil.catch(() => undefined);
    return hasil;
  };
  const nested = {
    query: async (text: string, values?: unknown[]) => {
      if (text === "BEGIN") {
        const sp = `akt_${++n}`;
        tumpuk.push(sp);
        return satu(`SAVEPOINT ${sp}`);
      }
      if (text === "COMMIT") return satu(`RELEASE SAVEPOINT ${tumpuk.pop()!}`);
      if (text === "ROLLBACK") {
        const sp = tumpuk.pop()!;
        await satu(`ROLLBACK TO SAVEPOINT ${sp}`);
        return satu(`RELEASE SAVEPOINT ${sp}`);
      }
      return satu(text, values);
    },
    release: () => undefined,
  };
  const g = globalThis as { __ngPgPool?: Pool };
  const lama = g.__ngPgPool;
  g.__ngPgPool = { query: nested.query, connect: async () => nested, end: async () => undefined, on: () => undefined } as unknown as Pool;
  try {
    // READ ONLY: dry-run tidak bisa menulis walau ada kekeliruan di kode rencana.
    await c.query(opsi.simpan ? "BEGIN" : "BEGIN READ ONLY");
    const hasil = await fn(c);
    await c.query(opsi.simpan ? "COMMIT" : "ROLLBACK");
    return hasil;
  } catch (e) {
    await c.query("ROLLBACK").catch(() => undefined);
    throw e;
  } finally {
    g.__ngPgPool = lama;
    await c.end();
  }
}
