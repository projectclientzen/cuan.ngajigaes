import { describe, expect, it } from "vitest";
import { rateClass } from "@/server/rate-limit";

const cls = (method: string, path: string) => rateClass(method, new URL(`http://localhost${path}`));

describe("rateClass", () => {
  it("sinkron katalog Scalev memakai kelas impor", () => {
    expect(cls("POST", "/api/v1/products/sync")).toBe("import");
  });
  it("tarik ulang order Scalev memakai kelas impor; simpan koneksi kelas mutasi", () => {
    expect(cls("POST", "/api/v1/integrations/scalev/sync")).toBe("import");
    expect(cls("PUT", "/api/v1/integrations/scalev")).toBe("mutation");
  });
  it("R-42: audit pixel (ratusan permintaan Scalev) memakai kelas impor", () => {
    expect(cls("POST", "/api/v1/ads/outside/pixel-audit")).toBe("import");
  });
  it.each([
    ["POST", "/api/v1/decisions", "mutation"],
    ["DELETE", "/api/v1/contacts/x/tags", "mutation"],
    ["POST", "/api/v1/broadcasts/x/approve", "mutation"],
    ["POST", "/api/v1/broadcasts/x/resume", "mutation"],
    ["POST", "/api/v1/ads/imports", "import"],
    ["POST", "/api/v1/ads/imports/x/approve", "import"],
    ["POST", "/api/v1/contacts/tags/import", "import"],
    ["POST", "/api/v1/exports", "export"],
    ["POST", "/api/v1/products/export", "export"],
    ["POST", "/api/v1/auth/password", "mutation"],
    ["POST", "/api/v1/experiments/export", "export"],
    ["GET", "/api/v1/orders?q=nadia", "search"],
    ["GET", "/api/v1/contacts?q=a", "search"],
  ])("%s %s → %s", (method, path, want) => expect(cls(method, path)).toBe(want));

  it.each([
    ["GET", "/api/v1/orders"],
    ["GET", "/api/v1/orders?q=%20"],
    ["GET", "/api/v1/events"],
    // Rem darurat, pencabutan sesi dan login/MFA tidak boleh tertahan kuota.
    ["POST", "/api/v1/woowa/emergency-stop"],
    ["POST", "/api/v1/broadcasts/x/pause"],
    ["POST", "/api/v1/broadcasts/x/cancel"],
    ["POST", "/api/v1/pipelines/x/pause"],
    ["POST", "/api/v1/pipelines/x/cancel"],
    ["POST", "/api/v1/auth/sessions"],
    ["POST", "/api/v1/auth/mfa/verify"],
    ["POST", "/api/v1/session"],
    // R-26: webhook tidak pernah dibatasi di sini.
    ["POST", "/api/webhooks/orderscalev"],
    ["POST", "/api/webhooks/scalev/x"],
  ])("%s %s → tidak dibatasi", (method, path) => expect(cls(method, path)).toBeNull());
});
