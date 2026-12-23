import { describe, expect, it } from "vitest";
import { can, effectivePermissions, permissionsOf, ROLES, sensitivePolicy, SENSITIVE_PERMISSIONS } from "@/domain/permissions";
import { SESSION_ABSOLUTE_SEC, SESSION_IDLE_SEC } from "@/server/auth-session";
import { redactForAudit } from "@/server/audit";
import { hmacId, clientIp } from "@/server/auth-keys";
import { scopeDataset } from "@/server/auth-scope";
import { simulationContext, type AuthContext } from "@/server/auth";
import { demoUserByRole } from "@/demo/users";
import type { Dataset } from "@/server/dataset";

describe("umur sesi (keputusan pemilik 24 Des 2026)", () => {
  it("menganggur 3 jam, batas mutlak 12 jam", () => {
    expect(SESSION_IDLE_SEC).toBe(10800);
    expect(SESSION_ABSOLUTE_SEC).toBe(43200);
  });
});

describe("izin (PRD 02)", () => {
  it("CS tidak bisa menandai lunas, mengatur, atau mengelola akses; Pengamat tidak punya data mentah", () => {
    for (const p of ["orders.mark_paid", "settings.write", "access.manage", "export.create"] as const) expect(can("cs", p)).toBe(false);
    expect(can("viewer", "orders.read")).toBe(false);
    expect(can("viewer", "orders.contact.read")).toBe(false);
    expect(can("viewer", "orders.contact.masked")).toBe(false);
    expect(can("viewer", "export.create")).toBe(false);
  });
  it("tandai lunas hanya pemilik dan keuangan; marketing tidak", () => {
    expect(ROLES.filter((r) => can(r, "orders.mark_paid"))).toEqual(["owner", "finance"]);
  });
  it("aksi sensitif: ubah target, ekspor, pengaturan, akses, tandai lunas", () => {
    expect(Object.keys(SENSITIVE_PERMISSIONS).sort()).toEqual(["access.manage", "ads.reconcile.review", "broadcasts.approve", "export.create", "finance.write", "maps.activate", "orders.mark_paid", "pipelines.activate", "privacy.manage", "settings.write", "targets.write"]);
    expect(sensitivePolicy("targets.write")?.maxAgeSec).toBeGreaterThan(0);
    expect(sensitivePolicy("orders.read")).toBeNull();
  });
  it("cakupan terbatas mencabut izin total toko dan iklan, tetap boleh baca order", () => {
    const p = effectivePermissions("marketing", true);
    expect(p).toContain("orders.read");
    expect(p).not.toContain("ads.read");
    expect(p).not.toContain("targets.read");
    expect(effectivePermissions("marketing", false)).toEqual(permissionsOf("marketing"));
  });
});

describe("audit dan pengenal berkunci", () => {
  it("redactForAudit membuang PII dan rahasia berdasarkan nama kunci dan pola", () => {
    const out = redactForAudit({ login: "a@b.co", password: "x", code: "123456", phone: "0812", note: "hubungi budi@mail.com atau 081234567890", n: 5, nested: { token: "t", ok: true } }) as Record<string, unknown>;
    expect(out.login).toBe("[disembunyikan]");
    expect(out.password).toBe("[disembunyikan]");
    expect(out.code).toBe("[disembunyikan]");
    expect(out.phone).toBe("[disembunyikan]");
    expect(out.note).toBe("hubungi [email] atau [angka]");
    expect(out.n).toBe(5);
    expect(out.nested).toEqual({ token: "[disembunyikan]", ok: true });
  });
  it("hmacId stabil, berbeda per tujuan dan per kunci, dan tidak memuat nilai asli", () => {
    const a = hmacId("login", "owner@ngajigaes.test", "s".repeat(32));
    expect(a).toBe(hmacId("login", "owner@ngajigaes.test", "s".repeat(32)));
    expect(a).not.toBe(hmacId("ip", "owner@ngajigaes.test", "s".repeat(32)));
    expect(a).not.toBe(hmacId("login", "owner@ngajigaes.test", "t".repeat(32)));
    expect(a).toMatch(/^[0-9a-f]{32}$/);
  });
  it("clientIp: entri terakhir X-Forwarded-For (ditambahkan proksi), bukan yang bisa dipalsukan klien", () => {
    expect(clientIp(new Request("http://x", { headers: { "x-forwarded-for": "6.6.6.6, 10.0.0.1" } }))).toBe("10.0.0.1");
    expect(clientIp(new Request("http://x", { headers: { "x-real-ip": "10.0.0.2" } }))).toBe("10.0.0.2");
    expect(clientIp(new Request("http://x"))).toBeNull();
  });
});

describe("scopeDataset (produk dan PIC)", () => {
  const ds = {
    products: [0, 1, 2].map((id) => ({ id, name: `P${id}`, short: "", kind: "", price: 10, status: "Aktif" as const, color: "" })),
    ads: [{ id: 0, name: "A", product: 0, campaign: "", audience: "", frequency: 1, prevFreq: 1 }],
    orders: [
      { id: "NG1", day: 1, date: "2026-12-01", product: 0, contact: 0, amount: 10, ad: 0, status: "Lunas" as const },
      { id: "NG2", day: 1, date: "2026-12-01", product: 1, contact: 1, amount: 20, ad: null, status: "Lunas" as const },
      { id: "NG3", day: 1, date: "2026-12-01", product: 2, contact: 2, amount: 30, ad: null, status: "Menunggu" as const },
    ],
    contacts: [0, 1, 2].map((id) => ({ id, name: `C${id}`, consent: true })),
    insights: [{ day: 1, date: "2026-12-01", ad: 0, spend: 5, impressions: 1, linkClicks: 1 }],
    tasks: [{ id: 1, title: "t", order: "NG3", owner: "x" }],
    finance: { unitCost: 1, feeRate: 0, overheadDaily: 0 },
    sourcesBase: {},
    productById: new Map(),
    adById: new Map(),
    contactById: new Map(),
  } as unknown as Dataset;
  const ctx = (grants: AuthContext["grants"]): AuthContext => ({ ...simulationContext(demoUserByRole("marketing"), "store-demo"), grants });

  it("tanpa pembatasan: dataset utuh (objek yang sama)", () => {
    expect(scopeDataset(ctx({ products: null, assignedOnly: false, assignedContacts: null }), ds)).toBe(ds);
  });
  it("produk: hanya order, kontak, produk, tugas milik produk itu; iklan dan insight dikosongkan", () => {
    const out = scopeDataset(ctx({ products: ["product-0", "product-1"], assignedOnly: false, assignedContacts: null }), ds);
    expect(out.orders.map((o) => o.id)).toEqual(["NG1", "NG2"]);
    expect(out.contacts.map((c) => c.id)).toEqual([0, 1]);
    expect(out.products.map((p) => p.id)).toEqual([0, 1]);
    expect(out.tasks).toEqual([]);
    expect(out.ads).toEqual([]);
    expect(out.insights).toEqual([]);
    expect(out.contactById.has(2)).toBe(false);
  });
  it("PIC: hanya kontak yang ditugaskan; gabungan dengan produk", () => {
    const pic = scopeDataset(ctx({ products: [], assignedOnly: true, assignedContacts: [2] }), ds);
    expect(pic.orders.map((o) => o.id)).toEqual(["NG3"]);
    expect(pic.tasks).toHaveLength(1);
    const both = scopeDataset(ctx({ products: ["product-0"], assignedOnly: true, assignedContacts: [2] }), ds);
    expect(both.orders.map((o) => o.id)).toEqual(["NG1", "NG3"]);
  });
  it("grant kosong tanpa produk dan tanpa kontak tidak melihat apa pun", () => {
    expect(scopeDataset(ctx({ products: [], assignedOnly: true, assignedContacts: [] }), ds).orders).toEqual([]);
  });
});
