// U07 pada CRM mode demo (in-memory): penawaran lanjutan tertaut ke order tujuan terverifikasi, ambigu ditandai, tanpa tebakan.
import { beforeEach, describe, expect, it } from "vitest";
import type { AuthContext } from "@/server/auth";
import { simulationContext } from "@/server/auth";
import { demoUserByRole } from "@/demo/users";
import { CrmError } from "@/server/crm/common";
import * as demo from "@/server/crm/demo";

const owner: AuthContext = simulationContext(demoUserByRole("owner"), "demo");

beforeEach(() => demo.resetDemoCrm());

/** Ambil peluang cross-sell bertahap `stage` dari kontak demo. */
function offerDeal(stage: string) {
  const c = demo.listContacts(owner, { tab: "all", cursor: 0, limit: 480 });
  for (const item of c.items) {
    const d = demo.getContact(owner, item.id).deals.find((x) => x.kind === "cross_sell" && x.stage === stage);
    if (d) return { contactId: item.id, deal: d };
  }
  throw new Error("peluang demo tidak ditemukan: " + stage);
}
const dealOf = (contactId: string, id: string) => demo.getContact(owner, contactId).deals.find((x) => x.id === id)!;

describe("U07 demo: tautan order hasil penawaran", () => {
  it("satu order tujuan lunas: tertaut, menang, nilai aktual = harga produk tujuan", () => {
    const { contactId, deal } = offerDeal("ditawari");
    expect(deal.link).toBeNull();
    const made = demo.simulateOfferOrders(deal.id, 1);
    const tick = demo.demoControl({ action: "tick" });
    expect(tick.stats.offersLinked).toBe(1);
    const after = dealOf(contactId, deal.id);
    expect(after.stage).toBe("menang");
    expect(after.result_order).toBe(made[0]);
    expect(after.result_paid).toBe(true);
    expect(after.link).toMatchObject({ state: "linked", reason: null, candidates: [] });
    expect(after.actual_value).toBe(String(Number(deal.potential)));
  });

  it("dua order tujuan: ambigu, tidak menang, tanpa order hasil, kandidat terdaftar", () => {
    const { contactId, deal } = offerDeal("berminat");
    const made = demo.simulateOfferOrders(deal.id, 2);
    demo.demoControl({ action: "tick" });
    const after = dealOf(contactId, deal.id);
    expect(after.stage).toBe("berminat");
    expect(after.result_order).toBeNull();
    expect(after.actual_value).toBeNull();
    expect(after.link).toMatchObject({ state: "ambiguous", reason: "MULTIPLE_CANDIDATES", candidates: [...made].sort() });
    expect(after.link!.reason_text).toMatch(/tanpa atribusi/);
    // putaran ulang tidak mengubah hasil
    const again = demo.demoControl({ action: "tick" });
    expect(again.stats.offersAmbiguous).toBe(0);
    expect(dealOf(contactId, deal.id).link!.state).toBe("ambiguous");
  });

  it("penawaran yang belum terkirim (siap_ditawari) tidak diatribusikan", () => {
    const { contactId, deal } = offerDeal("siap_ditawari");
    demo.simulateOfferOrders(deal.id, 1);
    demo.demoControl({ action: "tick" });
    const after = dealOf(contactId, deal.id);
    expect(after.stage).toBe("siap_ditawari");
    expect(after.link).toBeNull();
  });

  it("peluang akuisisi atau id acak ditolak untuk simulasi pembelian", () => {
    const c = demo.listContacts(owner, { tab: "all", cursor: 0, limit: 1 }).items[0]!;
    const acq = demo.getContact(owner, c.id).deals.find((x) => x.kind === "acquisition");
    if (acq) expect((() => { try { demo.simulateOfferOrders(acq.id, 1); } catch (e) { return e as CrmError; } return null; })()?.code).toBe("NOT_AN_OFFER");
    expect(() => demo.simulateOfferOrders("00000000-0000-4000-8000-000000000000", 1)).toThrow(CrmError);
  });

  it("order hasil tidak membuat kartu akuisisi kedua", () => {
    const { contactId, deal } = offerDeal("ditawari");
    const made = demo.simulateOfferOrders(deal.id, 1);
    demo.demoControl({ action: "tick" });
    const all = demo.getContact(owner, contactId).deals.filter((x) => x.result_order === made[0]);
    expect(all).toHaveLength(1);
    expect(all[0]!.kind).toBe("cross_sell");
  });
});
