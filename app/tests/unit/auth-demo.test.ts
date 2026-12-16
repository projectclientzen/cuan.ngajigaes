import { beforeEach, describe, expect, it, vi } from "vitest";
import { actAs, currentTestSession, get, params, send } from "./api-helpers";

vi.mock("@/server/session", () => ({ getSession: async () => currentTestSession() }));

import { GET as getOrders } from "@/app/api/v1/orders/route";
import { GET as getOrder } from "@/app/api/v1/orders/[id]/route";
import { GET as getMe } from "@/app/api/v1/me/route";
import { PUT as putTarget } from "@/app/api/v1/targets/[id]/route";
import { POST as postExport } from "@/app/api/v1/exports/route";
import { POST as postStore } from "@/app/api/v1/session/store/route";
import { POST as postMfaVerify } from "@/app/api/v1/auth/mfa/verify/route";
import { resetDemoState } from "@/server/demo-state";

beforeEach(() => {
  resetDemoState();
  actAs("owner");
});

describe("mode demo: toko dari sesi, bukan dari permintaan", () => {
  it("parameter toko selain toko sesi ditolak 403 tanpa data; toko sesi sendiri boleh", async () => {
    for (const q of ["store_id=store-b", "store=store-b", "storeId=store-demo"]) {
      const r = await getOrders(get(`/orders?${q}`));
      expect(r.status, q).toBe(403);
      const j = await r.json();
      expect(j.error.code).toBe("FORBIDDEN_STORE");
      expect(JSON.stringify(j)).not.toMatch(/NG\d{5}/);
    }
    expect((await getOrders(get("/orders?store_id=demo"))).status).toBe(200);
    const h = await getOrders(new Request("http://localhost/api/v1/orders", { headers: { "x-store-id": "store-b" } }));
    expect(h.status).toBe(403);
    expect((await getOrder(get("/orders/NG15790?store=lain"), params("NG15790"))).status).toBe(403);
  });

  it("ekspor dengan store_id lain di body atau filters ditolak", async () => {
    const a = await postExport(send("POST", "/exports", { kind: "orders", store_id: "store-b", filters: {} }));
    expect(a.status).toBe(403);
    const b = await postExport(send("POST", "/exports", { kind: "orders", filters: { store_id: "store-b" } }));
    expect(b.status).toBe(403);
    expect((await postExport(send("POST", "/exports", { kind: "orders", filters: {} }))).status).toBe(200);
  });

  it("demo dikecualikan dari MFA: ubah target dan ekspor jalan tanpa verifikasi", async () => {
    const put = await putTarget(send("PUT", "/targets/2026-12", { goal: 70_000_000, revision: 1 }), params("2026-12"));
    expect(put.status).toBe(200);
    const r = await postMfaVerify(send("POST", "/auth/mfa/verify", { code: "123456" }));
    expect(r.status).toBe(404);
  });

  it("ganti toko di demo: hanya toko demo", async () => {
    expect((await postStore(send("POST", "/session/store", { store_id: "demo" }))).status).toBe(200);
    const bad = await postStore(send("POST", "/session/store", { store_id: "store-b" }));
    expect(bad.status).toBe(403);
    actAs(null);
    expect((await postStore(send("POST", "/session/store", { store_id: "demo" }))).status).toBe(401);
  });

  it("/me memuat toko aktif dan izin efektif; header cache privat", async () => {
    const r = await getMe();
    expect(r.headers.get("cache-control")).toContain("no-store");
    const j = await r.json();
    expect(j.active_store_id).toBe("demo");
    expect(j.stores).toEqual([{ id: "demo", name: "NgajiGaes (simulasi)" }]);
    expect(j.permissions).toContain("orders.mark_paid");
    actAs("cs");
    const cs = await (await getMe()).json();
    expect(cs.permissions).not.toContain("orders.mark_paid");
    expect(cs.permissions).not.toContain("export.create");
  });
});
