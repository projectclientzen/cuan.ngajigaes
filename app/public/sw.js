// Service worker NgajiGaes. Hanya menyimpan halaman offline dan ikon. Respons /api/** dan halaman berisi data TIDAK PERNAH
// disimpan: data pelanggan dan pembatasan peran tidak boleh tertinggal di perangkat setelah keluar.
const CACHE = "ng-shell-v1";
const SHELL = ["/offline.html", "/icons/icon-192.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
// Hanya perpindahan halaman: selalu dari jaringan; halaman offline bila jaringan putus.
self.addEventListener("fetch", (event) => {
  if (event.request.mode !== "navigate" || new URL(event.request.url).pathname.startsWith("/api/")) return;
  event.respondWith(fetch(event.request).catch(() => caches.match("/offline.html")));
});
