// npm run perf:run — latensi API ringkasan pada DB beban (perf:seed) dengan 10 pengguna bersamaan.
// Menjalankan `next start` (APP_MODE=test) pada DB ngajigaes_perf, login 10 sesi, lalu menembak endpoint.
// Sasaran PRD 18 / IMPLEMENTASI P7: p95 permintaan API ringkasan <= 3000 ms. Hasil ke eksekusi/bukti-perf/.
// PERF_WRITE_MS=500,100 menambah skenario yang sama sambil satu order diubah tiap N ms (hanya DB ngajigaes_perf*).
// Perlu `npm run build` lebih dulu. Variabel: PERF_USERS=10 PERF_ITER=30 PERF_P95_MS=3000 PERF_PORT=3199 PERF_BASE_URL (server sudah jalan)
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus, totalmem } from "node:os";
import { resolve } from "node:path";
import { Client } from "pg";
import { lolosMfaPemilik } from "./lib/perf-mfa";

const USERS = Number(process.env.PERF_USERS ?? 10);
const ITER = Number(process.env.PERF_ITER ?? 30);
const LIMIT = Number(process.env.PERF_P95_MS ?? 3000);
const PORT = Number(process.env.PERF_PORT ?? 3199);
const OUT = resolve("..", "eksekusi", "bukti-perf");
const base = process.env.PERF_BASE_URL ?? `http://127.0.0.1:${PORT}`;

const dbUrl = readFileSync(resolve(".pgdata/perf-database-url"), "utf8").trim();
const creds = JSON.parse(readFileSync(resolve(".pgdata/perf-credentials.json"), "utf8")) as Record<string, string>;
// Hanya peran dengan izin ads.read, orders.read dan finance.read, supaya 403 tidak terhitung sebagai galat beban.
const LOGINS = ["owner@ngajigaes.test", "finance@ngajigaes.test"];

interface Sample { path: string; ms: number; status: number }

const pct = (a: number[], p: number): number => {
  const s = [...a].sort((x, y) => x - y);
  return s.length ? s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]! : 0;
};
const stats = (a: Sample[]) => {
  const ms = a.map((x) => x.ms);
  return { n: a.length, errors: a.filter((x) => x.status !== 200).length, p50: Math.round(pct(ms, 50)), p95: Math.round(pct(ms, 95)), p99: Math.round(pct(ms, 99)), max: Math.round(Math.max(0, ...ms)), mean: Math.round(ms.reduce((s, x) => s + x, 0) / Math.max(1, ms.length)) };
};

async function login(who: string): Promise<string> {
  const r = await fetch(`${base}/api/v1/session`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ login: who, password: creds[who] }) });
  if (!r.ok) throw new Error(`login ${who}: ${r.status} ${await r.text()}`);
  const c = r.headers.getSetCookie().map((x) => x.split(";")[0]).join("; ");
  if (!c) throw new Error("tanpa cookie sesi");
  return c;
}

async function hit(cookie: string, path: string): Promise<Sample> {
  const t = performance.now();
  try {
    const r = await fetch(`${base}${path}`, { headers: { cookie }, signal: AbortSignal.timeout(30_000) });
    await r.arrayBuffer();
    return { path, ms: performance.now() - t, status: r.status };
  } catch {
    return { path, ms: performance.now() - t, status: 0 }; // timeout 30 dtk atau koneksi putus: dihitung galat
  }
}

const Q = "from=2026-12-01&to=2026-12-15";
const SCENARIOS: Record<string, string[]> = {
  ringkasan: [`/api/v1/overview?${Q}`],
  campuran: [`/api/v1/overview?${Q}`, `/api/v1/ads/insights?${Q}`, `/api/v1/orders?${Q}&status=paid&limit=20`, `/api/v1/finance?${Q}`, `/api/v1/ads/suggestions`],
};

async function runScenario(name: string, cookies: string[], iter: number) {
  const paths = SCENARIOS[name]!;
  const samples: Sample[] = [];
  const t0 = performance.now();
  await Promise.all(
    cookies.map(async (c, u) => {
      for (let i = 0; i < iter; i++) samples.push(await hit(c, paths[(i + u) % paths.length]!));
    }),
  );
  const wall = (performance.now() - t0) / 1000;
  const byPath: Record<string, ReturnType<typeof stats>> = {};
  for (const p of paths) byPath[p.split("?")[0]!] = stats(samples.filter((s) => s.path === p));
  return { skenario: name, pengguna: cookies.length, permintaan: samples.length, durasi_dtk: Number(wall.toFixed(1)), rps: Number((samples.length / wall).toFixed(1)), ...stats(samples), per_endpoint: byPath };
}

/** Jalankan skenario sambil satu order lunas (rentang laporan) diubah tiap `ms`: confirmed <-> shipped, nilai tetap. */
async function withWrites(ms: number, run: () => ReturnType<typeof runScenario>) {
  if (!/\/ngajigaes_perf[a-z0-9_]*$/.test(dbUrl)) throw new Error("Tulisan beban hanya untuk DB ngajigaes_perf*.");
  const pg = new Client({ connectionString: dbUrl });
  await pg.connect();
  const ids = (await pg.query("select o.id from orders o join stores s on s.id = o.store_id where s.code = 'store-demo' and o.external_id like 'PF%' and o.paid_on between '2026-12-01' and '2026-12-15' order by o.external_id limit 500")).rows.map((r) => r.id as string);
  let stop = false;
  let writes = 0;
  const loop = (async () => {
    while (!stop) {
      await pg.query("update orders set order_status = case order_status when 'shipped' then 'confirmed' else 'shipped' end where id = $1", [ids[writes % ids.length]]);
      writes++;
      await new Promise((r) => setTimeout(r, ms));
    }
  })();
  try {
    const out = await run();
    return { ...out, skenario: `${out.skenario} + tulisan tiap ${ms} ms`, tulisan: writes + 0 };
  } finally {
    stop = true;
    await loop;
    await pg.end();
  }
}

async function main() {
  let child: ChildProcess | null = null;
  if (!process.env.PERF_BASE_URL) {
    // Dijalankan langsung (bukan lewat npx) supaya child.kill() benar-benar mematikan server.
    child = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(PORT)], {
      env: { ...process.env, APP_MODE: "test", DATABASE_URL: dbUrl, SESSION_SECRET: "perf-only-secret-not-for-use-0123456789abcdef" },
      stdio: ["ignore", "ignore", "inherit"],
    });
    for (let i = 0; i < 120; i++) {
      try { if ((await fetch(`${base}/masuk`)).ok) break; } catch { /* belum siap */ }
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  try {
    const pg = new Client({ connectionString: dbUrl });
    await pg.connect();
    const dataset = (await pg.query("select (select count(*) from orders o join stores s on s.id = o.store_id where s.code = 'store-demo')::int as orders_toko, (select count(*) from orders)::int as orders_total, (select count(*) from credits)::int as credits")).rows[0];
    await pg.end();
    const cookies: string[] = [];
    for (let i = 0; i < USERS; i++) cookies.push(await login(LOGINS[i % LOGINS.length]!));
    await lolosMfaPemilik(dbUrl);
    for (const c of cookies) await hit(c, `/api/v1/overview?${Q}`); // pemanasan (JIT, koneksi)
    const hasil = [];
    hasil.push(await runScenario("ringkasan", cookies.slice(0, 1), ITER));
    hasil[0]!.skenario = "ringkasan, 1 pengguna (dasar)";
    hasil.push(await runScenario("ringkasan", cookies, ITER));
    hasil.push(await runScenario("campuran", cookies, ITER));
    for (const ms of (process.env.PERF_WRITE_MS ?? "").split(",").filter(Boolean).map(Number)) {
      hasil.push(await withWrites(ms, () => runScenario("ringkasan", cookies, ITER)));
      hasil.push(await withWrites(ms, () => runScenario("campuran", cookies, ITER)));
    }
    const target = hasil[1]!;
    const out = {
      tanggal: new Date().toISOString(),
      lingkungan: { node: process.version, cpu: cpus().length, ram_gb: Number((totalmem() / 2 ** 30).toFixed(1)), db: "PostgreSQL lokal satu mesin dengan aplikasi", mode: "next start (build produksi), APP_MODE=test" },
      data: dataset,
      sasaran_p95_ms: LIMIT,
      lulus: target.p95 <= LIMIT && target.errors === 0,
      hasil,
    };
    mkdirSync(OUT, { recursive: true });
    const tag = process.env.PERF_TAG ? `-${process.env.PERF_TAG}` : "";
    writeFileSync(resolve(OUT, `ringkasan-100k${tag}.json`), JSON.stringify(out, null, 2) + "\n");
    console.log(JSON.stringify({ ...out, hasil: hasil.map(({ per_endpoint, ...r }) => ({ ...r, per_endpoint })) }, null, 2));
    if (!out.lulus) process.exitCode = 1;
  } finally {
    child?.kill();
  }
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
