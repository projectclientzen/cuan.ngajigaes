import { describe, expect, it } from "vitest";
import { base32Decode, base32Encode, decryptSecret, encryptSecret, hotp, matchTotp, normalizeRecovery, otpauthUri, totp } from "@/server/auth-mfa";

// Vektor uji RFC 6238 lampiran B (HMAC-SHA1, rahasia ASCII "12345678901234567890"; 8 digit, kita pakai 6 digit terakhir).
const RFC_SECRET = Buffer.from("12345678901234567890");
const VECTORS: [number, string][] = [
  [59, "94287082"],
  [1111111109, "07081804"],
  [1111111111, "14050471"],
  [1234567890, "89005924"],
  [2000000000, "69279037"],
  [20000000000, "65353130"],
];

describe("TOTP RFC 6238", () => {
  it.each(VECTORS)("T=%i → kode %s", (t, full) => {
    expect(hotp(RFC_SECRET, Math.floor(t / 30), 8)).toBe(full);
    expect(totp(RFC_SECRET, t * 1000)).toBe(full.slice(2));
  });

  it("base32 bolak-balik dan toleran huruf kecil/spasi", () => {
    const b = Buffer.from("rahasia-uji-123!");
    expect(base32Decode(base32Encode(b)).equals(b)).toBe(true);
    expect(base32Decode(base32Encode(b).toLowerCase().replace(/(.{4})/g, "$1 ")).equals(b)).toBe(true);
    expect(base32Encode(RFC_SECRET)).toBe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
    expect(() => base32Decode("!!")).toThrow();
  });

  it("matchTotp: toleransi ±1 langkah, di luar itu ditolak, format salah ditolak", () => {
    const now = 1_700_000_000_000;
    const step = Math.floor(now / 30000);
    expect(matchTotp(RFC_SECRET, totp(RFC_SECRET, now), now)).toBe(step);
    expect(matchTotp(RFC_SECRET, hotp(RFC_SECRET, step - 1), now)).toBe(step - 1);
    expect(matchTotp(RFC_SECRET, hotp(RFC_SECRET, step + 1), now)).toBe(step + 1);
    expect(matchTotp(RFC_SECRET, hotp(RFC_SECRET, step - 2), now)).toBeNull();
    expect(matchTotp(RFC_SECRET, hotp(RFC_SECRET, step + 3), now)).toBeNull();
    expect(matchTotp(RFC_SECRET, "12345", now)).toBeNull();
    expect(matchTotp(RFC_SECRET, "abcdef", now)).toBeNull();
  });

  it("URI otpauth memuat issuer, periode dan digit", () => {
    const u = otpauthUri("ABCDEF", "pemilik@ngajigaes.test");
    expect(u).toMatch(/^otpauth:\/\/totp\/NgajiGaes%3Apemilik%40ngajigaes\.test\?secret=ABCDEF&issuer=NgajiGaes&algorithm=SHA1&digits=6&period=30$/);
  });
});

describe("enkripsi rahasia MFA", () => {
  const key = Buffer.alloc(32, 9);
  it("bolak-balik dan berbeda tiap kali (IV acak)", () => {
    const a = encryptSecret(key, "JBSWY3DPEHPK3PXP", "user-1");
    const b = encryptSecret(key, "JBSWY3DPEHPK3PXP", "user-1");
    expect(a).not.toBe(b);
    expect(a).not.toContain("JBSWY3DPEHPK3PXP");
    expect(decryptSecret(key, a, "user-1")).toBe("JBSWY3DPEHPK3PXP");
  });
  it("menolak kunci salah, AAD (pengguna) lain dan data yang diubah", () => {
    const a = encryptSecret(key, "RAHASIA", "user-1");
    expect(() => decryptSecret(Buffer.alloc(32, 1), a, "user-1")).toThrow();
    expect(() => decryptSecret(key, a, "user-2")).toThrow();
    const parts = a.split(".");
    parts[3] = Buffer.from("xxxxxxx").toString("base64url");
    expect(() => decryptSecret(key, parts.join("."), "user-1")).toThrow();
    expect(() => decryptSecret(key, "v9.a.b.c", "user-1")).toThrow(/Format/);
  });
  it("kode cadangan dinormalkan", () => {
    expect(normalizeRecovery(" ABCDE-fghij ")).toBe("abcdefghij");
  });
});
