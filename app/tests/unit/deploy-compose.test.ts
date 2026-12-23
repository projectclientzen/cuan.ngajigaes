// Jaringan staging dan healthcheck: worker yang memanggil API luar punya jalan keluar, DB tidak, tanpa port masuk.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const read = (f: string) => readFileSync(new URL(`../../../deploy/${f}`, import.meta.url), "utf8");
type Compose = { services: Record<string, { networks?: string[]; ports?: unknown }>; networks?: Record<string, { internal?: boolean }> };
const base = parse(read("docker-compose.staging.yml"), { merge: true }) as Compose;
const vps = parse(read("docker-compose.vps-override.yml"), { merge: true }) as Compose;

describe("deploy/docker-compose", () => {
  it("jaringan: hanya worker, worker-woowa dan backup yang di egress; DB hanya di backend internal", () => {
    expect(base.networks!.backend!.internal).toBe(true);
    expect(base.networks!.egress!.internal).toBeFalsy();
    const onEgress = Object.keys(base.services).filter((n) => base.services[n]!.networks?.includes("egress"));
    expect(onEgress.sort()).toEqual(["backup", "worker", "worker-woowa"]);
    for (const n of ["worker", "worker-woowa"]) expect(base.services[n]!.networks).toContain("backend");
    expect(base.services.db!.networks).toEqual(["backend"]);
  });

  it("tanpa port terbit untuk DB dan worker, di berkas utama maupun override VPS", () => {
    for (const c of [base, vps]) for (const n of ["db", "worker", "worker-crm", "worker-woowa"]) expect(c.services[n]?.ports).toBeUndefined();
    for (const [, s] of Object.entries(vps.services)) expect(s.networks).toBeUndefined();
  });

  it("healthcheck image web memakai /api/v1/health", () => {
    expect(read("Dockerfile")).toContain("fetch('http://127.0.0.1:3100/api/v1/health')");
  });
});
