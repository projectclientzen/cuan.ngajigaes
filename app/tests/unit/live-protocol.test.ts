import { describe, expect, it } from "vitest";
import { LIVE_KINDS, kindVisibleTo, parseAfter, parseSse, sseFrame } from "@/domain/live";
import { permissionsOf, ROLES } from "@/domain/permissions";

describe("sseFrame / parseSse", () => {
  it("menulis id, event, data satu baris dan retry; parseSse membaca balik", () => {
    const text = sseFrame({ retry: 3000, id: 7, event: "change", data: { revision: 7, kinds: ["order"] } });
    expect(text).toBe('retry: 3000\nid: 7\nevent: change\ndata: {"revision":7,"kinds":["order"]}\n\n');
    const { frames, rest } = parseSse(text + sseFrame({ event: "heartbeat", data: { revision: 7 } }) + "event: change\nda");
    expect(frames).toHaveLength(2);
    expect(frames[0]).toMatchObject({ event: "change", id: "7", retry: 3000 });
    expect(JSON.parse(frames[0]!.data)).toEqual({ revision: 7, kinds: ["order"] });
    expect(frames[1]).toMatchObject({ event: "heartbeat", id: null });
    expect(rest).toBe("event: change\nda");
  });
  it("data tidak pernah memuat baris baru mentah (JSON satu baris)", () => {
    expect(sseFrame({ event: "x", data: { t: "a\nb" } })).toBe('event: x\ndata: {"t":"a\\nb"}\n\n');
  });
});

describe("parseAfter", () => {
  it("header menang atas query; kosong = sambungan baru", () => {
    expect(parseAfter(null, null)).toBeNull();
    expect(parseAfter("", "")).toBeNull();
    expect(parseAfter("12", "99")).toBe(12);
    expect(parseAfter(null, "5")).toBe(5);
    expect(parseAfter(" 0 ", null)).toBe(0);
  });
  it("menolak nilai bukan bilangan bulat tak negatif", () => {
    for (const bad of ["-1", "1.5", "abc", "1e3", "99999999999999999999"]) expect(parseAfter(bad, null)).toBe("invalid");
  });
});

describe("kindVisibleTo: penyaringan jenis menurut izin", () => {
  const vis = (role: (typeof ROLES)[number]) => LIVE_KINDS.filter((k) => kindVisibleTo(permissionsOf(role), k));
  it("pemilik melihat semua jenis", () => expect(vis("owner")).toEqual([...LIVE_KINDS]));
  it("pengamat hanya agregat: tanpa iklan, keputusan, kontak, produk", () => {
    const v = vis("viewer");
    expect(v).toContain("order");
    expect(v).toContain("target");
    for (const k of ["ad", "decision", "contact", "product", "pipeline", "intent"] as const) expect(v).not.toContain(k);
  });
  it("CS tidak melihat iklan dan keputusan; marketing melihat iklan", () => {
    expect(vis("cs")).not.toContain("ad");
    expect(vis("cs")).toContain("contact");
    expect(vis("marketing")).toContain("ad");
    expect(vis("marketing")).toContain("decision");
  });
  it("izin kosong tidak melihat apa pun", () => expect(LIVE_KINDS.filter((k) => kindVisibleTo([], k))).toEqual([]));
});
