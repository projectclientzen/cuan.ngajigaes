// R-36: balasan STOP (webhook WooWa) punya batas laju sendiri di nginx, lebih longgar dari webhook lain.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe.each(["staging.conf.template", "host-staging.conf.example"])("deploy/nginx/%s", (file) => {
  const conf = readFileSync(new URL(`../../../deploy/nginx/${file}`, import.meta.url), "utf8");
  const zoneOf = (location: string) => new RegExp(`location ${location} \\{[^}]*limit_req zone=(\\w+) burst=(\\d+)`).exec(conf)!.slice(1);

  it("woowa: zona sendiri 100 r/s burst 200; webhook lain tetap 20 r/s burst 40", () => {
    const [woowa, burst] = zoneOf("/api/webhooks/woowa/");
    const [other, otherBurst] = zoneOf("/api/webhooks/");
    expect(woowa).not.toBe(other);
    expect(burst).toBe("200");
    expect(otherBurst).toBe("40");
    expect(conf).toContain(`zone=${woowa}:10m rate=100r/s;`);
    expect(conf).toContain(`zone=${other}:10m rate=20r/s;`);
  });
});

describe("deploy/nginx/host-production.conf.example", () => {
  const conf = readFileSync(new URL("../../../deploy/nginx/host-production.conf.example", import.meta.url), "utf8");

  it("masuk dan webhook dibatasi lajunya di proksi", () => {
    expect(conf).toMatch(/location = \/api\/v1\/session \{[^}]*limit_req zone=masuk_produksi burst=10 nodelay;/);
    expect(conf).toContain("zone=masuk_produksi:10m rate=2r/s;");
    expect(conf).toMatch(/location \/api\/webhooks\/ \{[^}]*limit_req zone=webhooks_produksi/);
  });
});
