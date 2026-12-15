import { describe, expect, it } from "vitest";
import { csvCell, toCsv, CSV_BOM } from "@/domain/csv";
import { contactLabel, filterOrders, identityFor, isOrderId, maskName, paginate, type OrderFilter } from "@/domain/orders";
import type { OrderFact } from "@/domain/metrics";

describe("CSV", () => {
  it("melindungi dari CSV injection", () => {
    for (const bad of ["=1+1", "+62812", "-5", "@SUM(A1)", "\tcmd", "\rcmd"]) expect(csvCell(bad)).toMatch(/^"?'/);
    expect(csvCell("=HYPERLINK(\"x\")")).toBe("\"'=HYPERLINK(\"\"x\"\")\"");
  });
  it("angka negatif bertipe number tidak diubah", () => {
    expect(csvCell(-5)).toBe("-5");
    expect(csvCell(0)).toBe("0");
  });
  it("mengutip hanya bila perlu dan menangani null", () => {
    expect(csvCell("a;b")).toBe('"a;b"');
    expect(csvCell('a"b')).toBe('"a""b"');
    expect(csvCell("biasa")).toBe("biasa");
    expect(csvCell(null)).toBe("");
    expect(toCsv([["a", 1], ["b", null]])).toBe("a;1\r\nb;\r\n");
  });
  it("BOM UTF-8", () => expect(CSV_BOM).toBe("﻿"));
});

describe("kontak", () => {
  it("penyamaran nama", () => {
    expect(maskName("Nadia Ramadhan")).toBe("N*** R***");
    expect(contactLabel("Nadia Ramadhan", "masked")).toBe("N*** R***");
    expect(contactLabel("Nadia Ramadhan", "full")).toBe("Nadia Ramadhan");
    expect(contactLabel("Nadia Ramadhan", "hidden")).toBeNull();
  });
  it("identitas menurut izin", () => {
    expect(identityFor({ full: true, masked: true })).toBe("full");
    expect(identityFor({ full: false, masked: true })).toBe("masked");
    expect(identityFor({ full: false, masked: false })).toBe("hidden");
  });
});

describe("order", () => {
  const mk = (id: string, day: number, amount: number, ad: number | null, status: OrderFact["status"] = "Lunas"): OrderFact => ({ id, day, product: 0, amount, ad, status });
  const list = [mk("NG100", 1, 10, 0), mk("NG101", 2, 30, null), mk("NG102", 2, 20, 1, "Menunggu"), mk("NG103", 3, 5, 0)];
  const f = (o: Partial<OrderFilter> = {}): OrderFilter => ({ from: 0, to: 29, status: "all", sort: "date_desc", ...o });
  const hay = (o: OrderFact) => o.id;

  it("format ID order", () => {
    expect(isOrderId("NG15790")).toBe(true);
    for (const bad of ["ng15790", "NG12", "NG123456789012", "NG15790x", "../etc", ""]) expect(isOrderId(bad)).toBe(false);
  });
  it("filter status, atribusi dan iklan 0 (bukan falsy)", () => {
    expect(filterOrders(list, f({ status: "paid" }), hay)).toHaveLength(3);
    expect(filterOrders(list, f({ status: "pending" }), hay)).toHaveLength(1);
    expect(filterOrders(list, f({ ad: 0 }), hay).map((o) => o.id)).toEqual(["NG103", "NG100"]);
    expect(filterOrders(list, f({ attributed: "no" }), hay).map((o) => o.id)).toEqual(["NG101"]);
    expect(filterOrders(list, f({ attributed: "yes" }), hay)).toHaveLength(3);
  });
  it("rentang hari dan pencarian", () => {
    expect(filterOrders(list, f({ from: 2, to: 2 }), hay)).toHaveLength(2);
    expect(filterOrders(list, f({ q: "ng10" }), hay)).toHaveLength(4);
    expect(filterOrders(list, f({ q: "102" }), hay).map((o) => o.id)).toEqual(["NG102"]);
  });
  it("urutan", () => {
    expect(filterOrders(list, f({ sort: "date_asc" }), hay).map((o) => o.id)).toEqual(["NG100", "NG101", "NG102", "NG103"]);
    expect(filterOrders(list, f({ sort: "amount_desc" }), hay).map((o) => o.id)).toEqual(["NG101", "NG102", "NG100", "NG103"]);
    expect(filterOrders(list, f(), hay).map((o) => o.id)).toEqual(["NG103", "NG102", "NG101", "NG100"]);
  });
  it("paginasi offset", () => {
    expect(paginate([1, 2, 3, 4, 5], 0, 2)).toEqual({ rows: [1, 2], next: "2" });
    expect(paginate([1, 2, 3, 4, 5], 4, 2)).toEqual({ rows: [5], next: null });
    expect(paginate([1], 10, 2)).toEqual({ rows: [], next: null });
  });
});
