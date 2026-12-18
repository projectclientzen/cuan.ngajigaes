// U07: keputusan tautan order hasil penawaran (fungsi murni).
import { describe, expect, it } from "vitest";
import { DEFAULT_OFFER_VALID_HOURS, decideOfferLink, offerWindow, type CandidateOrder } from "../../src/domain/pipeline/offer-link";

const T = new Date("2026-12-10T10:00:00+07:00");
const h = (n: number) => new Date(T.getTime() + n * 3_600_000);
const cand = (orderId: string, hours: number, over: Partial<CandidateOrder> = {}): CandidateOrder => ({ orderId, paidAt: h(hours), targetValue: 90_000, takenByOtherDeal: false, ...over });
const input = (candidates: CandidateOrder[], over: { validHours?: number | null; originOrderId?: string | null } = {}) => ({ offeredAt: T, validHours: 72, originOrderId: "ASAL", candidates, ...over });

describe("offerWindow", () => {
  it("memakai valid_hours; bawaan 7 hari bila kosong atau tidak valid", () => {
    expect(offerWindow(T, 48).to.getTime() - T.getTime()).toBe(48 * 3_600_000);
    expect(DEFAULT_OFFER_VALID_HOURS).toBe(168);
    expect(offerWindow(T, null).to.getTime() - T.getTime()).toBe(168 * 3_600_000);
    expect(offerWindow(T, 0).to.getTime() - T.getTime()).toBe(168 * 3_600_000);
  });
});

describe("decideOfferLink", () => {
  it("tanpa kandidat: none", () => {
    expect(decideOfferLink(input([]))).toEqual({ kind: "none" });
  });

  it("satu kandidat dalam masa berlaku: tertaut dengan nilai aktual baris tujuan", () => {
    expect(decideOfferLink(input([cand("O1", 5, { targetValue: 60_000 })]))).toEqual({ kind: "linked", orderId: "O1", paidAt: h(5), actualValue: 60_000 });
  });

  it("batas: tepat saat ditawari dan tepat saat masa berlaku habis masih sah; sesudahnya tidak", () => {
    expect(decideOfferLink(input([cand("O1", 0)])).kind).toBe("linked");
    expect(decideOfferLink(input([cand("O1", 72)])).kind).toBe("linked");
    expect(decideOfferLink(input([cand("O1", 72.001)])).kind).toBe("none");
    expect(decideOfferLink(input([cand("O1", -0.001)])).kind).toBe("none");
  });

  it("order asal tidak pernah menjadi order hasil", () => {
    expect(decideOfferLink(input([cand("ASAL", 5)])).kind).toBe("none");
  });

  it("dua kandidat atau lebih: ambigu, tidak menebak yang terdekat; urutan kandidat stabil", () => {
    const r = decideOfferLink(input([cand("O2", 20), cand("O1", 10), cand("O3", 200)]));
    expect(r).toEqual({ kind: "ambiguous", reason: "MULTIPLE_CANDIDATES", orderIds: ["O1", "O2"] });
  });

  it("kandidat di luar jendela tidak membuat kandidat sah menjadi ambigu", () => {
    expect(decideOfferLink(input([cand("O1", 10), cand("LUAR", 500), cand("ASAL", 3)])).kind).toBe("linked");
  });

  it("kandidat tunggal yang sudah dipakai peluang lain: ambigu ORDER_TAKEN", () => {
    expect(decideOfferLink(input([cand("O1", 5, { takenByOtherDeal: true })]))).toEqual({ kind: "ambiguous", reason: "ORDER_TAKEN", orderIds: ["O1"] });
  });

  it("tanpa valid_hours memakai 7 hari", () => {
    expect(decideOfferLink(input([cand("O1", 160)], { validHours: null })).kind).toBe("linked");
    expect(decideOfferLink(input([cand("O1", 170)], { validHours: null })).kind).toBe("none");
  });
});
