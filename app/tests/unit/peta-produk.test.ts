import { describe, expect, it } from "vitest";
import { parseTagCsv, tagImportResult } from "@/domain/tag-import";
import { layout } from "@/features/product-map/MapDiagram";
import { templateOptions } from "@/server/woowa/broadcasts";
import type { RungDto } from "@/types/product-map";

const rung = (key: string, source: string, target: string) => ({ key, source, target, source_name: source, target_name: target }) as RungDto;

describe("diagram peta produk", () => {
  it("rantai tiga anak tangga mendapat empat kolom tanpa garis balik", () => {
    const { nodes, back } = layout([rung("1", "a", "b"), rung("2", "b", "c"), rung("3", "c", "d")]);
    expect(new Set(nodes.map((n) => n.x)).size).toBe(4);
    expect(back.size).toBe(0);
  });

  it("siklus di draf menjadi satu garis balik, simpul tetap di kolom berbeda", () => {
    const { nodes, back } = layout([rung("1", "a", "b"), rung("2", "b", "a")]);
    expect([...back]).toEqual(["2"]);
    expect(nodes[0]!.x).toBeLessThan(nodes[1]!.x);
  });
});

describe("impor tag CSV", () => {
  it("ID pelanggan peka huruf besar; UUID huruf besar tetap cocok", () => {
    const parsed = parseTagCsv("contact_id;tag\nPETA-W2;Webinar-Hadir:X\nABC-UUID;webinar-absen:x\n");
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const known = new Map([["PETA-W2", "1"], ["abc-uuid", "2"]]);
    const r = tagImportResult(parsed.rows, (k) => (known.has(k) ? { id: known.get(k)!, tags: new Set<string>() } : null));
    expect(r.add).toEqual([{ contactId: "1", tag: "webinar-hadir:x" }, { contactId: "2", tag: "webinar-absen:x" }]);
  });
});

describe("impor tag CSV: berkas bukan teks", () => {
  it("karakter NUL (mis. UTF-16 atau biner) ditolak dengan pesan, tidak sampai ke basis data", () => {
    expect(parseTagCsv("contact_id,tag\nABC\u0000,uji\n")).toEqual({ ok: false, error: "Berkas bukan teks CSV (simpan sebagai CSV UTF-8)." });
  });
});

describe("template after-sales", () => {
  it("tidak ditawarkan sebagai template broadcast", () => {
    const keys = templateOptions().map((t) => t.key);
    expect(keys).toContain("promo_produk");
    expect(keys.filter((k) => k.startsWith("aftersales_") || k.startsWith("webinar_"))).toEqual([]);
  });
});
