// Jaringan staging dan healthcheck: jalan keluar worker hanya lewat override opt-in, DB tidak pernah, tanpa port masuk.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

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
