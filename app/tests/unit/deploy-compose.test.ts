// Jaringan staging dan healthcheck: jalan keluar worker hanya lewat override opt-in, DB tidak pernah, tanpa port masuk.
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { loadEnv } from "@/server/env";

const read = (f: string) => readFileSync(new URL(`../../../deploy/${f}`, import.meta.url), "utf8");
type Compose = { services: Record<string, { networks?: string[]; ports?: unknown }>; networks?: Record<string, { internal?: boolean }> };
const base = parse(read("docker-compose.staging.yml"), { merge: true }) as Compose;
const vps = parse(read("docker-compose.vps-override.yml"), { merge: true }) as Compose;

describe("deploy/docker-compose", () => {
  const egress = parse(read("docker-compose.egress.yml")) as Compose;
  const onEgress = (c: Compose) => Object.keys(c.services).filter((n) => c.services[n]!.networks?.includes("egress")).sort();

  it("bawaan: worker tanpa jalan keluar, hanya backup di egress; DB hanya di backend internal", () => {
    expect(base.networks!.backend!.internal).toBe(true);
    expect(base.networks!.egress!.internal).toBeFalsy();
    expect(onEgress(base)).toEqual(["backup"]);
    for (const n of ["db", "worker", "worker-crm", "worker-woowa"]) expect(base.services[n]!.networks).toEqual(["backend"]);
  });

  it("override egress (opt-in): hanya worker dan worker-woowa yang mendapat egress, DB tidak disentuh", () => {
    expect(onEgress(egress)).toEqual(["worker", "worker-woowa"]);
    expect(Object.keys(egress.services).sort()).toEqual(["worker", "worker-woowa"]);
    for (const n of ["worker", "worker-woowa"]) expect(egress.services[n]!.networks).toContain("backend");
  });

  it("tanpa port terbit untuk DB dan worker di semua berkas; override VPS tidak mengubah jaringan", () => {
    for (const c of [base, vps, egress]) for (const n of ["db", "worker", "worker-crm", "worker-woowa"]) expect(c.services[n]?.ports).toBeUndefined();
    for (const s of Object.values(vps.services)) expect(s.networks).toBeUndefined();
  });

  it("tiap layanan memakai peran DB-nya sendiri; sandi superuser hanya di db dan roles (KEAMANAN R-01)", () => {
    const peran: Record<string, string> = { app: "app", backup: "app", worker: "worker", "worker-crm": "worker", "worker-woowa": "worker", seed: "migrate" };
    const env = (n: string) => (base.services[n] as { environment: Record<string, string> }).environment;
    for (const [n, role] of Object.entries(peran)) expect(env(n).DATABASE_URL, n).toMatch(new RegExp(`^postgres://ngajigaes_${role}:`));
    expect(env("migrate").MIGRATE_DATABASE_URL).toMatch(/^postgres:\/\/ngajigaes_migrate:/);
    for (const n of [...Object.keys(peran), "migrate"]) {
      for (const k of ["POSTGRES_PASSWORD", "NG_MIGRATE_DB_PASSWORD", "NG_APP_DB_PASSWORD", "NG_WORKER_DB_PASSWORD"]) expect(env(n)[k], `${n}.${k}`).toBe("");
    }
    expect(read("env.staging.example")).not.toMatch(/^(MIGRATE_|ADMIN_)?DATABASE_URL=/m);
  });

  it("healthcheck image web memakai /api/v1/health", () => {
    expect(read("Dockerfile")).toContain("fetch('http://127.0.0.1:3100/api/v1/health')");
  });
});

type Layanan = { networks?: string[]; ports?: string[]; profiles?: string[]; environment?: Record<string, string>; env_file?: string[]; cpus?: string; mem_limit?: string; restart?: string };
type Produksi = { name: string; services: Record<string, Layanan>; networks: Record<string, { internal?: boolean }> };
const envFile = (teks: string): Record<string, string> =>
  Object.fromEntries(teks.split("\n").filter((l) => /^[A-Z_0-9]+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));

describe("deploy/docker-compose.production", () => {
  const prod = parse(read("docker-compose.production.yml"), { merge: true }) as Produksi;
  const nama = Object.keys(prod.services).sort();

  it("proyek terpisah dari staging, tanpa seed dan tanpa proksi compose", () => {
    expect(prod.name).toBe("ngajigaes-produksi");
    expect(prod.name).not.toBe((base as unknown as { name: string }).name);
    expect(nama).toEqual(["app", "backup", "db", "migrate", "roles", "worker", "worker-crm", "worker-woowa"]);
    expect(read("docker-compose.production.yml")).not.toMatch(/db:seed|NG_SEED|env\.staging/);
  });

  it("semua proses aplikasi APP_MODE=live dan membaca env produksi saja", () => {
    for (const n of nama.filter((x) => x !== "db")) {
      expect(prod.services[n]!.environment?.APP_MODE, n).toBe("live");
      expect(prod.services[n]!.env_file![0], n).toBe("./env.production");
    }
  });

  it("DB dan worker tanpa ports; hanya app terbit, ke loopback 3130", () => {
    for (const n of nama.filter((x) => x !== "app")) expect(prod.services[n]!.ports, n).toBeUndefined();
    expect(prod.services.app!.ports).toEqual(["127.0.0.1:3130:3100"]);
  });

  it("worker tanpa egress bawaan; DB hanya di backend internal", () => {
    expect(prod.networks.backend!.internal).toBe(true);
    for (const n of ["db", "roles", "migrate", "worker", "worker-crm", "worker-woowa"]) expect(prod.services[n]!.networks, n).toEqual(["backend"]);
    expect(nama.filter((n) => prod.services[n]!.networks?.includes("egress"))).toEqual(["backup"]);
    const egress = parse(read("docker-compose.egress.yml")) as Compose;
    for (const n of Object.keys(egress.services)) expect(prod.services[n], n).toBeDefined();
  });

  it("backup (punya jalan keluar) tidak memegang rahasia konektor maupun aplikasi (R-56, R-62)", () => {
    const rahasia = ["SCALEV_API_KEY", "SCALEV_WEBHOOK_SIGNING_SECRET", "META_ACCESS_TOKEN", "WOOWA_API_KEY", "WOOWA_WEBHOOK_TOKEN", "WOOWA_WEBHOOK_TOKEN_PREVIOUS", "SESSION_SECRET", "MFA_ENCRYPTION_KEY", "IDENTITY_KEY"];
    for (const c of [prod, base as unknown as Produksi]) for (const k of rahasia) expect(c.services.backup!.environment![k], k).toBe("");
  });

  it("batas egress (R-59): worker dan backup hanya internal, proksi satu-satunya jalan keluar, NAT edge mati", () => {
    const teks = read("docker-compose.batas-egress.yml");
    const batas = parse(teks.replace("!override ", ""), { merge: true }) as Produksi & { networks: { edge: { driver_opts: Record<string, string> } } };
    // Tanpa !override daftar jaringan backup digabung dengan dasar, jadi egress-nya tidak hilang.
    expect(teks).toMatch(/backup:\n(?: {4}.*\n)*? {4}networks: !override \[backend\]/);
    const jaringan = (n: string) => batas.services[n]?.networks ?? prod.services[n]!.networks!;
    expect(Object.keys(batas.services).filter((n) => jaringan(n).includes("egress"))).toEqual(["proksi-keluar"]);
    expect(batas.networks.edge.driver_opts["com.docker.network.bridge.enable_ip_masquerade"]).toBe("false");
    for (const n of ["app", "worker", "backup"]) expect(batas.services[n]!.environment, n).toMatchObject({ NODE_USE_ENV_PROXY: "1", HTTPS_PROXY: "http://proksi-keluar:3128" });
    // R-78: worker-woowa keluar lewat port sendiri yang hanya mengizinkan notifapi.com; daftar layanan lain tidak bertambah.
    expect(batas.services["worker-woowa"]!.environment).toMatchObject({ NODE_USE_ENV_PROXY: "1", HTTPS_PROXY: "http://proksi-keluar:3129" });
    const proksi = batas.services["proksi-keluar"]!;
    expect(proksi.environment!.EGRESS_HOSTS_WOOWA).toBe("notifapi.com");
    expect(proksi.environment!.EGRESS_HOSTS).toBe("api.scalev.com graph.facebook.com ${RCLONE_CONFIG_OFFSITE_ENDPOINT:-} ${EGRESS_HOSTS_TAMBAHAN:-}");
    expect(proksi.env_file).toBeUndefined();
    expect(proksi.ports).toBeUndefined();
  });

  it("layanan yang jalan terus dibatasi CPU dan RAM", () => {
    for (const n of nama.filter((x) => x !== "migrate" && x !== "roles")) {
      expect(prod.services[n]!.cpus, n).toBeDefined();
      expect(prod.services[n]!.mem_limit, n).toBeDefined();
      expect(prod.services[n]!.restart, n).toBe("unless-stopped");
    }
  });

  it("tiap layanan memakai peran DB-nya sendiri; sandi superuser hanya di db dan roles (KEAMANAN R-01)", () => {
    const env = (n: string) => prod.services[n]!.environment!;
    const peran: Record<string, string> = { app: "app", backup: "app", worker: "worker", "worker-crm": "worker", "worker-woowa": "worker" };
    for (const [n, role] of Object.entries(peran)) expect(env(n).DATABASE_URL, n).toMatch(new RegExp(`^postgres://ngajigaes_${role}:`));
    expect(env("migrate").MIGRATE_DATABASE_URL).toMatch(/^postgres:\/\/ngajigaes_migrate:/);
    for (const n of [...Object.keys(peran), "migrate"]) {
      for (const k of ["POSTGRES_PASSWORD", "NG_MIGRATE_DB_PASSWORD", "NG_APP_DB_PASSWORD", "NG_WORKER_DB_PASSWORD"]) expect(env(n)[k], `${n}.${k}`).toBe("");
    }
    expect(read("env.production.example")).not.toMatch(/^(MIGRATE_|ADMIN_)?DATABASE_URL=/m);
  });

  it("contoh env: konektor, kirim dan alarm mati; backup lokal dulu; nilai contoh ditolak saat start", () => {
    const e = envFile(read("env.production.example"));
    for (const k of ["CONNECTORS_ENABLED", "META_SYNC_ENABLED", "WOOWA_SEND_ENABLED", "ALERTS_ENABLED"]) expect(e[k], k).toBe("false");
    expect(e.META_PURCHASE_VALUE_VALIDATED).toBe("true"); // keputusan pemilik 23 Des 2026
    expect(e.APP_MODE).toBe("live");
    expect(() => loadEnv(e)).toThrow();
    expect(envFile(read("env.ops.production.example")).OFFSITE_REMOTE).toBe("");
    expect(read("env.ops.production.example")).toMatch(/^#OFFSITE_REMOTE=offsite:[^/]+\/cuan-dashboard\/produksi$/m);
  });

  it("gen-env-staging.sh production membuat rahasia yang diterima mode live", () => {
    const dir = mkdtempSync(join(tmpdir(), "ng-env-"));
    try {
      for (const f of ["scripts", "env.production.example", "env.ops.production.example"]) cpSync(new URL(`../../../deploy/${f}`, import.meta.url), join(dir, f), { recursive: true });
      execFileSync("bash", [join(dir, "scripts/gen-env-staging.sh"), "production"], { stdio: "pipe" });
      const e = envFile(readFileSync(join(dir, "env.production"), "utf8"));
      // DATABASE_URL disusun compose dari sandi peran.
      expect(() => loadEnv({ ...e, DATABASE_URL: `postgres://ngajigaes_app:${e.NG_APP_DB_PASSWORD}@db:5432/ngajigaes_prod` })).not.toThrow();
      const sandi = [e.POSTGRES_PASSWORD, e.NG_MIGRATE_DB_PASSWORD, e.NG_APP_DB_PASSWORD, e.NG_WORKER_DB_PASSWORD];
      for (const s of sandi) expect(s).toMatch(/^[0-9a-f]{64}$/);
      expect(new Set(sandi).size).toBe(4);
      expect(envFile(readFileSync(join(dir, "env.ops.production"), "utf8")).AGE_RECIPIENT).toMatch(/GANTI/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("nginx host produksi menunjuk port produksi dan tidak bentrok nama dengan staging", () => {
    const conf = read("nginx/host-production.conf.example");
    const staging = read("nginx/host-staging.conf.example");
    expect(conf).toContain("server 127.0.0.1:3130;");
    expect(conf).not.toMatch(/staging_app|3120;|STAGING_HOST/);
    for (const m of conf.matchAll(/(?:^upstream |zone=)([a-z_]+)/gm)) expect(staging, m[1]).not.toMatch(new RegExp(`(upstream |zone=)${m[1]}\\b`));
    // Setiap location yang meneruskan memakai header proksi (XFF ditimpa).
    expect(conf.match(/proxy_pass http/g)!.length).toBe(conf.match(/include \/etc\/nginx\/snippets\/proxy-headers\.conf;/g)!.length);
    expect(conf).not.toMatch(/^\s*http2 on;/m);
  });

  it("berkas env produksi diabaikan git dan konteks build", () => {
    for (const f of [".gitignore", "Dockerfile.dockerignore"]) {
      expect(read(f), f).toMatch(/env\.production$/m);
      expect(read(f), f).toMatch(/env\.ops\.production$/m);
    }
  });
});
