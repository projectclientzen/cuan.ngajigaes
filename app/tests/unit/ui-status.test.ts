import { describe, expect, it } from "vitest";
import { evaluationBadge, orderStatusBadge } from "@/components/ui/StatusBadge/status";

describe("evaluationBadge", () => {
  it("memetakan semua evaluasi iklan", () => {
    expect(evaluationBadge("ok")).toEqual({ label: "ROAS ≥ 3,5×", tone: "green" });
    expect(evaluationBadge("watch")).toEqual({ label: "Pantau", tone: "amber" });
    expect(evaluationBadge("fatigue")).toEqual({ label: "Cek materi", tone: "red" });
    expect(evaluationBadge("insufficient")).toEqual({ label: "Cek data", tone: "gray" });
    expect(evaluationBadge("no_orders")).toEqual({ label: "Cek data", tone: "gray" });
    expect(evaluationBadge("held")).toEqual({ label: "Tertunda", tone: "amber" });
  });
  it("nilai tak dikenal jatuh ke Cek data, bukan hijau", () => {
    expect(evaluationBadge("baru")).toEqual({ label: "Cek data", tone: "gray" });
  });
});

describe("orderStatusBadge", () => {
  it("label teks untuk setiap status", () => {
    expect(orderStatusBadge("paid").label).toBe("Lunas");
    expect(orderStatusBadge("pending").tone).toBe("amber");
    expect(orderStatusBadge("refunded").label).toBe("Refund");
    expect(orderStatusBadge("cancelled").tone).toBe("gray");
  });
});
