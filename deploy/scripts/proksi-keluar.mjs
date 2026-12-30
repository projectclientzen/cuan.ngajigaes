// Proksi keluar (R-59): meneruskan HTTPS (CONNECT) hanya ke host yang diizinkan, port 443. Selain itu 403.
// Satu daftar per port: 3128 = EGRESS_HOSTS, 3129 = EGRESS_HOSTS_WOOWA (worker-woowa, R-78).
// Tanpa dependensi; dijalankan image worker oleh docker-compose.batas-egress.yml. Tidak membuka TLS.
import http from "node:http";
import net from "node:net";
import { pathToFileURL } from "node:url";

/** Nama host dari daftar dipisah spasi atau koma; boleh berupa URL (mis. endpoint R2). */
export const daftarHost = (teks) =>
  new Set(
    String(teks ?? "")
      .split(/[\s,]+/)
      .filter(Boolean)
      .map((x) => new URL(x.includes("://") ? x : `https://${x}`).hostname),
  );

export function buatProksi(hosts, { sambung = (host, port) => net.connect(port, host), log = console.log } = {}) {
  const server = http.createServer((_req, res) => res.writeHead(403).end());
  server.on("connect", (req, klien, awal) => {
    klien.on("error", () => klien.destroy());
    const titik = req.url.lastIndexOf(":");
    const host = req.url.slice(0, titik).toLowerCase();
    if (req.url.slice(titik + 1) !== "443" || !hosts.has(host)) {
      log(`tolak ${req.url}`);
      klien.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
      return;
    }
    const tujuan = sambung(host, 443);
    tujuan.on("error", (e) => {
      log(`gagal ${host}: ${e.code ?? e.message}`);
      klien.destroy();
    });
    klien.on("close", () => tujuan.destroy());
    tujuan.once("connect", () => {
      klien.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      tujuan.write(awal);
      tujuan.pipe(klien);
      klien.pipe(tujuan);
    });
  });
  return server;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  for (const [port, nama] of [[3128, "EGRESS_HOSTS"], [3129, "EGRESS_HOSTS_WOOWA"]]) {
    const hosts = daftarHost(process.env[nama]);
    buatProksi(hosts).listen(port, () => console.log(`proksi-keluar :${port}, host diizinkan: ${[...hosts].join(" ") || "(tidak ada)"}`));
  }
}
