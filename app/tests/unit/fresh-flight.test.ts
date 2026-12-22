import { describe, expect, it, vi } from "vitest";
import { freshFlight } from "@/server/repo/flight";

/** fn yang selesainya diatur tes; `started` = nomor eksekusi yang sudah dimulai. */
function manual() {
  const jobs: { resolve: () => void; reject: (e: Error) => void }[] = [];
  const fn = () =>
    new Promise<number>((resolve, reject) => {
      const n = jobs.length;
      jobs.push({ resolve: () => resolve(n), reject });
    });
  return { jobs, fn };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("freshFlight", () => {
  it("pemanggil saat eksekusi berjalan berbagi SATU eksekusi berikutnya, bukan hasil yang sedang jalan", async () => {
    const run = freshFlight<number>();
    const { jobs, fn } = manual();
    const a = run("t", fn);
    expect(run.waiting("t")).toBeUndefined();
    const b = run("t", fn);
    const c = run("t", fn);
    expect(c).toBe(b);
    expect(run.waiting("t")).toBe(b);
    expect(jobs).toHaveLength(1);
    jobs[0]!.resolve();
    expect(await a).toBe(0);
    await tick();
    expect(run.waiting("t")).toBeUndefined(); // sudah mulai: pendatang baru tidak boleh ikut
    const d = run("t", fn);
    expect(d).not.toBe(b);
    jobs[1]!.resolve();
    expect(await b).toBe(1);
    await tick();
    jobs[2]!.resolve();
    expect(await d).toBe(2);
    expect(jobs).toHaveLength(3);
  });

  it("gagalnya satu eksekusi tidak menular ke antrean, dan kunci lain tidak saling menunggu", async () => {
    const run = freshFlight<number>();
    const { jobs, fn } = manual();
    const a = run("toko-1", fn);
    const b = run("toko-1", fn);
    const other = run("toko-2", fn);
    expect(jobs).toHaveLength(2);
    jobs[0]!.reject(new Error("putus"));
    await expect(a).rejects.toThrow("putus");
    await tick();
    jobs[2]!.resolve();
    expect(await b).toBe(2);
    jobs[1]!.resolve();
    expect(await other).toBe(1);
  });

  it("eksekusi yang menggantung melepas antrean sesudah batas waktu", async () => {
    vi.useFakeTimers();
    try {
      const run = freshFlight<number>(1_000);
      const { jobs, fn } = manual();
      void run("t", fn); // tidak pernah selesai
      const b = run("t", fn);
      await vi.advanceTimersByTimeAsync(999);
      expect(jobs).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(jobs).toHaveLength(2);
      jobs[1]!.resolve();
      expect(await b).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
