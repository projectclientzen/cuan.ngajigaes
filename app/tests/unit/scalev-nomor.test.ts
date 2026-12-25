// Nomor pembeli dari payload Scalev: normalisasi ke +62, toleran, dan tidak pernah membuat order gagal.
import { describe, expect, it } from "vitest";
import { normalizeOrderData, parseCustomer, phoneKeys } from "@/server/scalev/payload";

const phone = (customer: Record<string, unknown>, data: Record<string, unknown> = {}) => parseCustomer({ ...data, customer: { id: "C1", name: "Uji", ...customer } })!.phone;

describe("nomor pembeli pada payload order", () => {
  it.each(["081290012345", "+6281290012345", "6281290012345", "81290012345", "0812-9001-2345", "0812 9001 2345", "+62 (812) 9001.2345", "+62 081290012345", 6281290012345])("%s", (raw) => {
    expect(phone({ phone: raw })).toBe("+6281290012345");
  });

  it.each(["0812-34", "bukan nomor", "021 555 1234", "+65 8123 4567", "+81 90 1234 5678", "081290012345 / 081290012346"])("tidak valid: %s", (raw) => {
    expect(phone({ phone: raw })).toBeNull();
  });

  it("tanpa bidang, kosong atau bentuk aneh: undefined, tidak melempar", () => {
    for (const c of [{}, { phone: "" }, { phone: null }, { phone: { a: 1 } }, { phone: ["0812"] }, { phone: 1.5 }]) expect(phone(c)).toBeUndefined();
  });

  it("nama bidang lain dan bidang valid sesudah yang cacat diterima", () => {
    expect(phone({ phone_number: "081290012345" })).toBe("+6281290012345");
    expect(phone({ phone: "-", whatsapp: "081290012345" })).toBe("+6281290012345");
  });

  it("alamat tujuan hanya dipakai bila customer tidak membawa nomor", () => {
    const tujuan = { destination_address: { phone: "081300000001" } };
    expect(phone({}, tujuan)).toBe("+6281300000001");
    expect(phone({}, { shipping_address: { phone: "081300000002" } })).toBe("+6281300000002");
    expect(phone({ phone: "081290012345" }, tujuan)).toBe("+6281290012345");
    expect(phone({ phone: "0812" }, tujuan)).toBeNull();
  });

  it("tanpa customer.id tidak ada pelanggan; snapshot membawa nomor dan nama bidang tanpa nilai", () => {
    expect(parseCustomer({ customer: { phone: "081290012345" } })).toBeNull();
    const data = { order_id: "O1", customer: { id: "C1", phone: "081290012345" }, destination_address: { phone: "081300000001" } };
    expect(normalizeOrderData(data).customer).toEqual({ externalId: "C1", name: "Pelanggan", phone: "+6281290012345" });
    expect(phoneKeys(data)).toEqual(["customer.phone", "destination_address.phone"]);
    expect(normalizeOrderData(data).phoneKeys).toEqual(["customer.phone", "destination_address.phone"]);
  });
});
