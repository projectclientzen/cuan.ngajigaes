import { describe, expect, it } from "vitest";
import { safeNext } from "@/domain/redirect";

describe("safeNext", () => {
  it("menerima rute internal", () => {
    expect(safeNext("/iklan?x=1")).toBe("/iklan?x=1");
  });
  it("menolak rute luar dan berbahaya", () => {
    for (const bad of ["//evil.com", "/\\evil.com", "https://evil.com", "javascript:alert(1)", "", null, undefined, "/masuk", "/api/v1/me"]) {
      expect(safeNext(bad)).toBe("/ringkasan");
    }
  });
});
