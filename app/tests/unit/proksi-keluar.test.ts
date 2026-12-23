// R-59: proksi keluar hanya meneruskan CONNECT ke host yang diizinkan, port 443. Tujuan diganti server lokal.
import { once } from "node:events";
import net from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
// @ts-expect-error modul .mjs di deploy/scripts, tanpa tipe
import { buatProksi, daftarHost } from "../../../deploy/scripts/proksi-keluar.mjs";

const gema = net.createServer((s) => s.pipe(s));
const tersambung: string[] = [];
const hosts = daftarHost("api.scalev.com graph.facebook.com https://akun123.r2.cloudflarestorage.com");
const proksi = buatProksi(hosts, {
  sambung: (host: string) => {
    tersambung.push(host);
    return net.connect((gema.address() as net.AddressInfo).port, "127.0.0.1");
  },
  log: () => {},
});

beforeAll(async () => {
  await once(gema.listen(0, "127.0.0.1"), "listening");
  await once(proksi.listen(0, "127.0.0.1"), "listening");
});
afterAll(() => {
  proksi.close();
  gema.close();
});

/** Kirim satu permintaan mentah; kembalikan balasan sampai `cukup` muncul atau soket ditutup. */
const kirim = (teks: string, cukup: string) =>
  new Promise<string>((ok, gagal) => {
    const s = net.connect((proksi.address() as net.AddressInfo).port, "127.0.0.1", () => s.write(teks));
    let isi = "";
    s.on("data", (d) => {
      isi += d;
      if (isi.includes(cukup)) {
        s.destroy();
        ok(isi);
      }
    });
    s.on("close", () => ok(isi));
    s.on("error", gagal);
  });
const connect = (tujuan: string, lanjut = "") => kirim(`CONNECT ${tujuan} HTTP/1.1\r\nHost: ${tujuan}\r\n\r\n${lanjut}`, lanjut || "\r\n\r\n");

describe("proksi-keluar", () => {
  it("URL endpoint R2 dari env dibaca sebagai nama host; isian kosong dibuang", () => {
    expect([...hosts]).toEqual(["api.scalev.com", "graph.facebook.com", "akun123.r2.cloudflarestorage.com"]);
    expect([...daftarHost("  ,  ")]).toEqual([]);
  });

  it("host yang diizinkan diteruskan dua arah", async () => {
    expect(await connect("API.Scalev.com:443", "halo-gema")).toMatch(/^HTTP\/1\.1 200 [\s\S]*halo-gema$/);
  });

  it("host lain, port lain, IP, subdomain tiruan dan HTTP polos ditolak tanpa menyambung", async () => {
    const sebelum = tersambung.length;
    for (const t of ["example.com:443", "api.scalev.com:5432", "1.1.1.1:443", "api.scalev.com.jahat.example:443", "x.api.scalev.com:443", "db:5432", "api.scalev.com"]) {
      expect(await connect(t), t).toMatch(/^HTTP\/1\.1 403/);
    }
    expect(await kirim("GET http://api.scalev.com/ HTTP/1.1\r\nHost: api.scalev.com\r\n\r\n", "\r\n\r\n")).toMatch(/^HTTP\/1\.1 403/);
    expect(tersambung.length).toBe(sebelum);
  });
});
