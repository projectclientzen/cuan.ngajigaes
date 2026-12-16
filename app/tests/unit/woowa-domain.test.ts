import { describe, expect, it } from "vitest";
import { buildAudience, countsBalance, type Candidate } from "@/domain/woowa/audience";
import { decideSend, DEFAULT_LIMITS, nextWindowStart, type MessageMeta, type SendFacts } from "@/domain/woowa/dispatch";
import { isStopKeyword, maskPhone, normalizePhoneId } from "@/domain/woowa/phone";
import { applyEvidence, canCheckStatus, canOfferResend } from "@/domain/woowa/status";
import { findWoowaTemplate, previewCases, renderMessage, WOOWA_TEMPLATES } from "@/domain/woowa/templates";

describe("normalisasi nomor", () => {
  it("empat format yang sama menghasilkan satu kunci", () => {
    for (const raw of ["0812-3456-7890", "+62 812 3456 7890", "6281234567890", "81234567890", "(0812) 3456.7890", "+62 0812 3456 7890"]) {
      expect(normalizePhoneId(raw)).toBe("+6281234567890");
    }
  });
  it("menolak nomor tidak valid", () => {
    for (const raw of ["", null, "0812", "abc", "0212345678", "+1 415 555 0100", "0812 3456 78901234567"]) expect(normalizePhoneId(raw as string)).toBeNull();
  });
  it("tidak pernah menampilkan nomor penuh", () => {
    expect(maskPhone("+6281234567890")).toBe("+62 812-****-7890");
    expect(maskPhone(null)).toBe("—");
  });
  it("kata STOP hanya kecocokan seluruh pesan", () => {
    for (const t of ["STOP", " stop ", "Berhenti.", "unsubscribe", "BERHENTI BERLANGGANAN"]) expect(isStopKeyword(t)).toBe(true);
    for (const t of ["tolong stop kirim promo besok", "stopper", "", null]) expect(isStopKeyword(t as string)).toBe(false);
  });
});

const cand = (id: string, over: Partial<Candidate> = {}): Candidate => ({
  contactId: id, name: `N ${id}`, rawPhone: `0812${id.padStart(8, "0")}`, consent: "granted", blocked: false, ownsTarget: false, promoSent7d: 0, irrelevant: null, ...over,
});

describe("audiens", () => {
  it("satu alasan utama per baris dan jumlah selalu cocok", () => {
    const list = [
      cand("1"),
      cand("2", { rawPhone: "+62 812 0000 0001" }), // duplikat format lain dari 1
      cand("3", { rawPhone: null }),
      cand("4", { consent: "none" }),
      cand("5", { consent: "revoked" }),
      cand("6", { ownsTarget: true }),
      cand("7", { promoSent7d: 2 }),
      cand("8", { irrelevant: "Ada pembayaran menunggu" }),
      cand("9"),
      cand("10", { rawPhone: "0812" }),
    ];
    const a = buildAudience(list);
    expect(a.counts.initial).toBe(10);
    expect(countsBalance(a.counts)).toBe(true);
    expect(a.counts.eligible).toBe(2);
    expect(a.counts.excluded).toEqual({ invalid_contact: 2, opt_out: 1, duplicate: 1, no_consent: 1, already_owned: 1, frequency_limit: 1, irrelevant: 1 });
    expect(a.rows.find((r) => r.contactId === "2")?.reason).toBe("duplicate");
  });
  it("STOP pada satu profil memblokir seluruh nomor yang dipakai bersama", () => {
    const a = buildAudience([cand("1"), cand("2", { rawPhone: "+62 812 0000 0001", blocked: true })]);
    expect(a.counts.eligible).toBe(0);
    expect(a.counts.excluded.opt_out).toBe(2);
  });
  it("hasil stabil terhadap urutan masukan", () => {
    const l = [cand("3"), cand("1"), cand("2", { rawPhone: "62812 0000 0001" })];
    expect(buildAudience(l).rows.map((r) => r.reason)).toEqual(buildAudience([...l].reverse()).rows.map((r) => r.reason));
  });
});

const meta = (o: Partial<MessageMeta> = {}): MessageMeta => ({ source: "broadcast", purpose: "promo", mode: "simulation", attempts: 0, holds: 0, expiresAt: null, ...o });
const facts = (o: Partial<SendFacts> = {}): SendFacts => ({
  now: new Date("2026-12-15T10:00:00+07:00"), sendEnabled: false, senderHalted: false, transportReady: true, paused: false, cancelled: false, destinationBlocked: false, consent: "granted",
  payment: "na", intent: "na", owns: false, link: "ok", versionOk: true, templateApproved: true, internalAllowed: "na", sentAuto24h: 0, sentPromo7d: 0, sentToday: 0, ...o,
});
const cancelCode = (d: ReturnType<typeof decideSend>) => (d.action === "cancel" ? d.code : d.action === "hold" ? `hold:${d.code}` : "send");

describe("keputusan kirim", () => {
  it("kasus normal dikirim", () => expect(decideSend(meta(), facts()).action).toBe("send"));
  it("STOP dan izin mengalahkan segalanya", () => {
    expect(cancelCode(decideSend(meta(), facts({ destinationBlocked: true, senderHalted: true })))).toBe("OPT_OUT");
    expect(cancelCode(decideSend(meta(), facts({ consent: "revoked" })))).toBe("OPT_OUT");
    expect(cancelCode(decideSend(meta(), facts({ consent: "none" })))).toBe("NO_CONSENT");
    expect(cancelCode(decideSend(meta({ purpose: "payment_reminder" }), facts({ consent: "none", payment: "unpaid" })))).toBe("send");
  });
  it("U03: bayar tepat sebelum kirim dibatalkan, status tidak terverifikasi ditahan", () => {
    const m = meta({ source: "flow", purpose: "payment_reminder" });
    expect(cancelCode(decideSend(m, facts({ payment: "paid" })))).toBe("PAID");
    expect(cancelCode(decideSend(m, facts({ payment: "unknown" })))).toBe("hold:PAYMENT_UNVERIFIED");
    expect(cancelCode(decideSend(m, facts({ payment: "unpaid" })))).toBe("send");
    expect(cancelCode(decideSend({ ...m, holds: DEFAULT_LIMITS.maxHolds - 1 }, facts({ payment: "unknown" })))).toBe("UNCERTAIN_EXHAUSTED");
  });
  it("pascapembelian hanya untuk order yang terbukti lunas", () => {
    const m = meta({ source: "postpurchase", purpose: "post_purchase" });
    expect(cancelCode(decideSend(m, facts({ payment: "paid" })))).toBe("send");
    expect(cancelCode(decideSend(m, facts({ payment: "unknown" })))).toBe("hold:PAYMENT_UNVERIFIED");
    expect(cancelCode(decideSend(m, facts({ payment: "unpaid" })))).toBe("ORDER_CLOSED");
  });
  it("tautan, versi, template dan batas waktu", () => {
    expect(cancelCode(decideSend(meta(), facts({ link: "missing" })))).toBe("LINK_INVALID");
    expect(cancelCode(decideSend(meta(), facts({ link: "expired" })))).toBe("LINK_INVALID");
    expect(cancelCode(decideSend(meta(), facts({ versionOk: false })))).toBe("VERSION_CHANGED");
    expect(cancelCode(decideSend(meta(), facts({ templateApproved: false })))).toBe("TEMPLATE_RETIRED");
    expect(cancelCode(decideSend(meta({ expiresAt: new Date("2026-12-15T09:00:00+07:00") }), facts()))).toBe("EXPIRED");
  });
  it("mode uji internal dan produksi", () => {
    expect(cancelCode(decideSend(meta({ mode: "internal_test" }), facts({ internalAllowed: false })))).toBe("NOT_ALLOWED_TEST");
    expect(cancelCode(decideSend(meta({ mode: "internal_test" }), facts({ internalAllowed: true })))).toBe("send");
    expect(cancelCode(decideSend(meta({ mode: "production" }), facts({ sendEnabled: false })))).toBe("hold:SEND_DISABLED");
  });
  it("batas frekuensi: satu pesan otomatis per 24 jam, dua promosi per 7 hari", () => {
    expect(cancelCode(decideSend(meta({ source: "flow", purpose: "checkout_recovery" }), facts({ intent: "abandoned", sentAuto24h: 1 })))).toBe("FREQUENCY_LIMIT");
    expect(cancelCode(decideSend(meta(), facts({ sentPromo7d: 2 })))).toBe("FREQUENCY_LIMIT");
    expect(cancelCode(decideSend(meta(), facts({ sentAuto24h: 5 })))).toBe("send");
  });
  it("henti darurat, jeda, sesi, jam kirim dan kuota menahan", () => {
    expect(cancelCode(decideSend(meta(), facts({ senderHalted: true })))).toBe("hold:EMERGENCY_STOP");
    expect(cancelCode(decideSend(meta(), facts({ paused: true })))).toBe("hold:PAUSED");
    expect(cancelCode(decideSend(meta(), facts({ transportReady: false })))).toBe("hold:TRANSPORT_DOWN");
    const night = decideSend(meta(), facts({ now: new Date("2026-12-15T20:00:00+07:00") }));
    expect(night).toEqual({ action: "hold", code: "OUTSIDE_WINDOW", until: new Date("2026-12-16T09:00:00+07:00") });
    expect(cancelCode(decideSend(meta(), facts({ sentToday: DEFAULT_LIMITS.dailyQuota })))).toBe("hold:DAILY_QUOTA");
    expect(nextWindowStart(new Date("2026-12-15T06:00:00+07:00"), 9)).toEqual(new Date("2026-12-15T09:00:00+07:00"));
  });
});

describe("status dan bukti", () => {
  it("sampai, dibaca, dibalas hanya maju dan callback telat tidak memundurkan", () => {
    expect(applyEvidence("accepted", "delivered")).toEqual({ next: "delivered", changed: true });
    expect(applyEvidence("delivered", "accepted")).toEqual({ next: "delivered", changed: false });
    expect(applyEvidence("read", "delivered").changed).toBe(false);
    expect(applyEvidence("delivered", "failed").changed).toBe(false);
  });
  it("bukti sampai memulihkan pesan unknown; pesan yang belum keluar tidak berubah oleh callback", () => {
    expect(applyEvidence("unknown", "delivered").next).toBe("delivered");
    expect(applyEvidence("queued", "delivered").changed).toBe(false);
    expect(applyEvidence("blocked", "accepted").changed).toBe(false);
  });
  it("kirim ulang tidak ditawarkan saat ambigu", () => {
    expect(canOfferResend("unknown")).toBe(false);
    expect(canOfferResend("failed")).toBe(true);
    expect(canCheckStatus("unknown")).toBe(true);
  });
});

describe("template", () => {
  it("template alur P5 tetap, ditambah promo dan pascabeli", () => {
    expect(WOOWA_TEMPLATES.map((t) => t.key)).toEqual(expect.arrayContaining(["pengingat_bayar", "checkout_pulih", "tawaran_upsell", "tawaran_cross_sell", "promo_produk", "pascabeli_terima_kasih"]));
  });
  it("nama kosong memakai sapaan umum, tautan kosong memblokir", () => {
    const t = findWoowaTemplate("promo_produk", 1)!;
    const cases = previewCases(t);
    expect(cases[0]!.text).toContain("Rahma");
    expect(cases[1]!.text).toContain("Halo Kak,");
    expect(cases[2]!.blocked).toBe(true);
    expect(renderMessage(t, { "contact.first_name": "", "offer.url": "https://x.test", "offer.product_name": "Buku" }).missingLink).toBe(false);
  });
});
