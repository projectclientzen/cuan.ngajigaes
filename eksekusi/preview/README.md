# Galeri preview (screenshot)

Halaman privat claude.ai "Preview NgajiGaes" (slug 3826d811-0cee-4088-981a-5286050b1b4e) berisi screenshot setiap layar
mode demo. Diperbarui orchestrator setelah hasil agen ditinjau dan digabung ke `main-g5fjx8`.

1. `cd app && npm run build`, lalu `APP_MODE=demo SESSION_SECRET=<32+ karakter> npx next start -H 127.0.0.1 -p 3200`.
2. Salin folder ini ke direktori kerja sementara, `mkdir -p site/img`, jalankan `node shoot.cjs <path-app> 3200`.
3. Perbarui `status.json` (status layar, agen, riwayat), jalankan `node gen.cjs <commit> "<waktu WIB>"`.
4. Publish `site/` (index.html + img/) ke artifact di atas.

Screenshot tidak di-commit. Bukan aplikasi live; preview interaktif butuh project Vercel yang dibuat pemilik.
