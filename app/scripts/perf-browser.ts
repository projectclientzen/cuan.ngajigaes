// npm run perf:browser — latensi browser (Chromium) halaman /ringkasan pada DB beban, terpisah dari latensi API.
// Mengukur waktu dari navigasi sampai kartu "Omzet lunas" terisi (nilai tampil) dan LCP. 1 pengguna, lalu 10 pengguna bersamaan.
// Perlu `npm run build` dan `npm run perf:seed` lebih dulu. PW_CHROMIUM=/path/chromium bila Chromium bukan bawaan Playwright.
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium, type BrowserContext } from "@playwright/test";
import { lolosMfaPemilik } from "./lib/perf-mfa";

const USERS = Number(process.env.PERF_USERS ?? 10);
const ITER = Number(process.env.PERF_ITER ?? 5);
const PORT = Number(process.env.PERF_PORT ?? 3198);
const base = `http://127.0.0.1:${PORT}`;
const dbUrl = readFileSync(resolve(".pgdata/perf-database-url"), "utf8").trim();
const creds = JSON.parse(readFileSync(resolve(".pgdata/perf-credentials.json"), "utf8")) as Record<string, string>;
const LOGINS = ["owner@ngajigaes.test", "finance@ngajigaes.test"];

const pct = (a: number[], p: number) => {
  const s = [...a].sort((x, y) => x - y);
  return s.length ? s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]! : 0;
};
const summ = (a: number[]) => ({ n: a.length, p50: Math.round(pct(a, 50)), p95: Math.round(pct(a, 95)), max: Math.round(Math.max(0, ...a)) });

async function visit(ctx: BrowserContext): Promise<{ kpi: number; lcp: number }> {
  const page = await ctx.newPage();
  try {
    await page.addInitScript(() => {
      (window as unknown as { __lcp: number }).__lcp = 0;
      new PerformanceObserver((l) => {
        for (const e of l.getEntries()) (window as unknown as { __lcp: number }).__lcp = e.startTime;
      }).observe({ type: "largest-contentful-paint", buffered: true });
    });
    const t = performance.now();
    await page.goto(`${base}/ringkasan`, { waitUntil: "commit" });
    await page.getByRole("link", { name: /Omzet lunas/ }).filter({ hasText: /Rp\s?[\d.]+/ }).first().waitFor({ state: "visible", timeout: 60_000 });
    const kpi = performance.now() - t;
    await page.waitForTimeout(300);
    const lcp = await page.evaluate(() => (window as unknown as { __lcp: number }).__lcp);
    return { kpi, lcp };
  } finally {
    await page.close();
  }
}

async function main() {
  const child: ChildProcess = spawn("npx", ["next", "start", "-H", "127.0.0.1", "-p", String(PORT)], {
    env: { ...process.env, APP_MODE: "test", DATABASE_URL: dbUrl, SESSION_SECRET: "perf-only-secret-not-for-use-0123456789abcdef" },
    stdio: ["ignore", "ignore", "inherit"],
  });
  try {
    for (let i = 0; i < 120; i++) {
      try { if ((await fetch(`${base}/masuk`)).ok) break; } catch { /* belum siap */ }
      await new Promise((r) => setTimeout(r, 500));
    }
    const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM || undefined, args: ["--no-sandbox"] });
    const contexts: BrowserContext[] = [];
    for (let i = 0; i < USERS; i++) {
      const ctx = await browser.newContext({ baseURL: base, viewport: { width: 1440, height: 900 } });
      const who = LOGINS[i % LOGINS.length]!;
      const r = await ctx.request.post("/api/v1/session", { data: { login: who, password: creds[who] } });
      if (!r.ok()) throw new Error(`login ${who}: ${r.status()}`);
      contexts.push(ctx);
    }
    await lolosMfaPemilik(dbUrl);
    await visit(contexts[0]!); // pemanasan
    const run = async (cs: BrowserContext[]) => {
      const kpi: number[] = [];
      const lcp: number[] = [];
      await Promise.all(cs.map(async (c) => { for (let i = 0; i < ITER; i++) { const v = await visit(c); kpi.push(v.kpi); lcp.push(v.lcp); } }));
      return { pengguna: cs.length, kunjungan: kpi.length, kpi_terisi_ms: summ(kpi), lcp_ms: summ(lcp) };
    };
    const out = {
      tanggal: new Date().toISOString(),
      catatan: "Browser dan server satu mesin, tanpa jaringan nyata. Waktu = navigasi sampai nilai Omzet lunas tampil. Bukan angka produksi.",
      hasil: [await run(contexts.slice(0, 1)), await run(contexts)],
    };
    await browser.close();
    const dir = resolve("..", "eksekusi", "bukti-perf");
    mkdirSync(dir, { recursive: true });
    writeFileSync(resolve(dir, "ringkasan-100k-browser.json"), JSON.stringify(out, null, 2) + "\n");
    console.log(JSON.stringify(out, null, 2));
  } finally {
    child.kill();
  }
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
