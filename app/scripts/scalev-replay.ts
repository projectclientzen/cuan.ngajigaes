// npm run scalev:replay -- [opsi]
// Menandatangani dan mengirim N payload SINTETIS ke webhook lokal (uji U15). Hanya ke loopback; tidak pernah
// menghubungi Scalev atau jaringan luar. Server harus berjalan dengan APP_MODE=test (npm run build && APP_MODE=test npm run start)
// terhadap DB yang sama dengan DATABASE_URL skrip ini.
//
// Opsi:
//   --url http://127.0.0.1:3100   basis URL server (wajib loopback)
//   --store store-demo            kode toko (cari koneksi Scalev simulasi toko itu)
//   --connection <uuid>           ID koneksi eksplisit (menggantikan --store)
//   --count 100                   jumlah event (default 100)
//   --concurrency 8               permintaan paralel (default 8)
//   --dup 0                       jumlah pengiriman ulang event yang sama (uji duplikat)
//   --drain                       jalankan worker dalam proses ini sampai antrean kosong, lalu laporkan latensi terima->terapkan
//   --init-secret                 buat rahasia lokal bila belum ada (.pgdata/secrets/sim-scalev-webhook)
//   --bad-signature 0             jumlah permintaan bertanda tangan salah (harus 401)
// Rahasia: NG_SCALEV_REPLAY_SECRET, atau referensi rahasia koneksi (bawaan local:sim-scalev-webhook).
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { Pool } from "pg";
import { assertSafeDatabaseUrl, resolveDatabaseUrl } from "../src/server/db/url";
import { resolveSecret, secretsDir } from "../src/server/secrets";
import { computeSignature, signatureScheme } from "../src/server/scalev/signature";
import { SIM_DEFAULT_SECRET_REF } from "../src/server/scalev/webhook";
import { orderLifecycle, bytes } from "../tests/fixtures/scalev/builders";

function arg(name: string, def?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return def;
  const v = process.argv[i + 1];
  return v && !v.startsWith("--") ? v : "true";
}
const flag = (n: string) => process.argv.includes(`--${n}`);

function pct(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
}

async function main() {
  if (process.env.APP_MODE === "live") throw new Error("scalev:replay tidak boleh dijalankan pada APP_MODE=live.");
  const base = new URL(arg("url", "http://127.0.0.1:3100")!);
  if (!["127.0.0.1", "localhost", "[::1]", "::1"].includes(base.hostname)) throw new Error("--url harus loopback (127.0.0.1/localhost): alat ini tidak mengirim ke jaringan luar.");
  const count = Number(arg("count", "100"));
  const concurrency = Math.max(1, Number(arg("concurrency", "8")));
  const dup = Number(arg("dup", "0"));
  const badSig = Number(arg("bad-signature", "0"));
  if (!Number.isInteger(count) || count < 1 || count > 100_000) throw new Error("--count harus bilangan bulat 1..100000.");

  const dbUrl = resolveDatabaseUrl();
  if (!dbUrl) throw new Error("DATABASE_URL belum diatur. Jalankan `npm run db:up`.");
  assertSafeDatabaseUrl(dbUrl);
  const pool = new Pool({ connectionString: dbUrl, max: 4 });

  try {
    const storeCode = arg("store", "store-demo")!;
    const conn = arg("connection")
      ? (await pool.query<{ id: string; store_id: string; webhook_secret_ref: string | null; mode: string }>(
          "select id::text, store_id::text, webhook_secret_ref, mode from connections where id = $1 and provider = 'scalev'", [arg("connection")])).rows[0]
      : (await pool.query<{ id: string; store_id: string; webhook_secret_ref: string | null; mode: string }>(
          `select c.id::text, c.store_id::text, c.webhook_secret_ref, c.mode from connections c join stores s on s.id = c.store_id
            where s.code = $1 and c.provider = 'scalev' and c.mode = 'simulation' order by c.created_at limit 1`, [storeCode])).rows[0];
    if (!conn) throw new Error("Koneksi Scalev simulasi tidak ditemukan. Jalankan db:migrate dan db:seed:test.");
    if (conn.mode !== "simulation") throw new Error("Alat replay hanya untuk koneksi simulasi.");

    const ref = conn.webhook_secret_ref ?? SIM_DEFAULT_SECRET_REF;
    let secret = process.env.NG_SCALEV_REPLAY_SECRET?.trim() || resolveSecret(ref);
    if (!secret && flag("init-secret") && ref === SIM_DEFAULT_SECRET_REF) {
      const f = resolve(secretsDir(), ref.slice("local:".length));
      if (!existsSync(f)) {
        mkdirSync(dirname(f), { recursive: true });
        writeFileSync(f, randomBytes(24).toString("base64url") + "\n", { mode: 0o600 });
        console.log(`Rahasia simulasi dibuat di ${f}. Mulai ulang server bila sudah berjalan.`);
      }
      secret = resolveSecret(ref);
    }
    if (!secret) throw new Error(`Rahasia webhook (${ref}) belum ada. Pakai --init-secret atau set NG_SCALEV_REPLAY_SECRET.`);

    const variants = (await pool.query<{ external_variant_id: string }>("select external_variant_id from product_map where store_id = $1 order by external_variant_id", [conn.store_id])).rows.map((r) => r.external_variant_id);
    if (variants.length === 0) throw new Error("Toko tidak punya pemetaan varian (jalankan seed).");

    // Susun event: tiga event per order (created, paid, settled), ID unik per run.
    const tag = Date.now().toString(36);
    const prefix = `rpl-${tag}`;
    const events: ReturnType<typeof orderLifecycle> = [];
    for (let o = 0; events.length < count; o++) {
      const v = variants[o % variants.length]!;
      const life = orderLifecycle({ order: `RPL${tag}-${o + 1}`, day: 1 + (o % 14), hour: 8 + (o % 10), variants: [[v, 50000 + (o % 5) * 10000]] }, prefix);
      for (const e of life) if (events.length < count) events.push(e);
    }
    const sends: { body: Buffer; good: boolean }[] = events.map((e) => ({ body: bytes(e.body), good: true }));
    for (let i = 0; i < dup; i++) sends.push({ body: sends[i % events.length]!.body, good: true });
    for (let i = 0; i < badSig; i++) sends.push({ body: bytes({ event: "order.created", unique_id: `${prefix}-bad-${i}`, data: {} }), good: false });

    const scheme = signatureScheme();
    const url = new URL(`/api/webhooks/scalev/${conn.id}`, base);
    const lat: number[] = [];
    const codes = new Map<number, number>();
    let next = 0;
    const t0 = Date.now();
    await Promise.all(
      Array.from({ length: concurrency }, async () => {
        while (next < sends.length) {
          const s = sends[next++]!;
          const sig = s.good ? computeSignature(secret!, s.body, scheme) : computeSignature("tanda-tangan-salah-sengaja-0000", s.body, scheme);
          const t = performance.now();
          const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json", [scheme.header]: sig }, body: new Uint8Array(s.body) });
          lat.push(performance.now() - t);
          codes.set(r.status, (codes.get(r.status) ?? 0) + 1);
          await r.arrayBuffer();
        }
      }),
    );
    const sendMs = Date.now() - t0;
    lat.sort((a, b) => a - b);
    const report: Record<string, unknown> = {
      url: url.origin + "/api/webhooks/scalev/<koneksi>",
      prefix,
      kirim: sends.length,
      status_http: Object.fromEntries([...codes.entries()].sort()),
      durasi_kirim_ms: sendMs,
      latensi_http_ms: { p50: Math.round(pct(lat, 50)), p95: Math.round(pct(lat, 95)), maks: Math.round(lat[lat.length - 1] ?? 0) },
    };

    if (flag("drain")) {
      // Worker dalam proses ini memakai DATABASE_URL yang sama.
      process.env.DATABASE_URL ??= dbUrl;
      const { tick } = await import("../workers/index");
      const { closePool } = await import("../src/server/db/pool");
      const t1 = Date.now();
      let applied = 0;
      for (let idle = 0; idle < 3; ) {
        const n = await tick("replay-drain");
        applied += n;
        idle = n === 0 ? idle + 1 : 0;
      }
      await closePool();
      const q = await pool.query<{ n: string; p50: number; p95: number; max: number; within10: string; state_ok: string }>(
        `select count(*)::text as n,
                coalesce(percentile_cont(0.5) within group (order by extract(epoch from applied_at - received_at)), 0) as p50,
                coalesce(percentile_cont(0.95) within group (order by extract(epoch from applied_at - received_at)), 0) as p95,
                coalesce(max(extract(epoch from applied_at - received_at)), 0) as max,
                count(*) filter (where applied_at - received_at <= interval '10 seconds')::text as within10,
                count(*) filter (where state = 'applied')::text as state_ok
           from event_inbox where store_id = $1 and external_event_id like $2`,
        [conn.store_id, `${prefix}-%`],
      );
      const r = q.rows[0]!;
      report.drain = {
        pekerjaan_diproses: applied,
        durasi_ms: Date.now() - t1,
        event_applied: Number(r.state_ok),
        event_dalam_10_detik: Number(r.within10),
        latensi_terima_ke_terapkan_detik: { p50: Number(r.p50.toFixed(3)), p95: Number(r.p95.toFixed(3)), maks: Number(Number(r.max).toFixed(3)) },
      };
    }
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await pool.end();
  }
}

main().catch((e) => {
  console.error("GAGAL:", e instanceof Error ? e.message : e);
  process.exit(1);
});
