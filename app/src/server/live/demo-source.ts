// Sumber perubahan in-memory untuk mode demo (tanpa PostgreSQL). Revisi per toko naik tiap perubahan state demo
// (target, keputusan iklan, Meta tertunda). Hilang saat proses mulai ulang: klien dengan revisi lebih tinggi menerima `resync`.
import type { LiveKind } from "@/domain/live";
import type { Bounds, LiveSource, RawChange } from "./source";

const KEEP = 1000;

interface StoreLog {
  rows: RawChange[];
  last: number;
  wakers: Set<() => void>;
}

export class DemoSource implements LiveSource {
  private stores = new Map<string, StoreLog>();

  private log(store: string): StoreLog {
    let s = this.stores.get(store);
    if (!s) this.stores.set(store, (s = { rows: [], last: 0, wakers: new Set() }));
    return s;
  }

  /** Tambah satu revisi dan bangunkan pelanggan toko itu. */
  publish(store: string, kind: LiveKind): number {
    const s = this.log(store);
    s.last++;
    s.rows.push({ revision: s.last, kind });
    if (s.rows.length > KEEP) s.rows.splice(0, s.rows.length - KEEP);
    for (const w of [...s.wakers]) w();
    return s.last;
  }

  async resolveStore(code: string): Promise<string | null> {
    return code || null;
  }

  async bounds(store: string): Promise<Bounds> {
    const s = this.log(store);
    return { min: s.rows[0]?.revision ?? s.last + 1, max: s.last };
  }

  async since(store: string, after: number, limit: number): Promise<RawChange[]> {
    return this.log(store).rows.filter((r) => r.revision > after).slice(0, limit);
  }

  onWake(store: string, cb: () => void): () => void {
    const s = this.log(store);
    s.wakers.add(cb);
    return () => void s.wakers.delete(cb);
  }
}
