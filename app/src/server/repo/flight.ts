/**
 * Setiap pemanggil menerima hasil eksekusi `fn` yang DIMULAI sesudah ia memanggil (tidak pernah lebih lama), dengan paling
 * banyak satu eksekusi berjalan dan satu menunggu per kunci. Pemanggil yang datang bersamaan berbagi eksekusi menunggu itu.
 * Eksekusi yang belum selesai sesudah `maxMs` melepas antrean (pool tidak memakai statement_timeout).
 */
export function freshFlight<T>(maxMs = 30_000) {
  const running = new Map<string, Promise<void>>();
  const queued = new Map<string, Promise<T>>();
  /** Eksekusi yang menunggu giliran: belum dimulai, jadi hasilnya pasti segar bagi siapa pun yang ikut sekarang. */
  run.waiting = (key: string): Promise<T> | undefined => queued.get(key);
  return run;

  function run(key: string, fn: () => Promise<T>): Promise<T> {
    const waiting = queued.get(key);
    if (waiting) return waiting;
    const start = (): Promise<T> => {
      queued.delete(key);
      const out = fn();
      // Gagalnya eksekusi ini milik pemanggilnya saja; antrean berikutnya tetap jalan.
      const done: Promise<void> = new Promise<void>((free) => {
        const timer = setTimeout(free, maxMs);
        const settle = (): void => {
          clearTimeout(timer);
          free();
        };
        out.then(settle, settle);
      }).then(() => {
        if (running.get(key) === done) running.delete(key);
      });
      running.set(key, done);
      return out;
    };
    const busy = running.get(key);
    if (!busy) return start();
    const next = busy.then(start);
    queued.set(key, next);
    return next;
  }
}
