# Agen AI · sandi sementara dan ganti sandi

Cabang `agen/sandi-sementara` dari `main-g5fjx8` (`7e8e899`). Kerja dan uji lokal. Tanpa jaringan penyedia, kunci nyata atau deploy.

Prosedur: [OPERASI.md](../OPERASI.md) bagian 9. Risiko: [KEAMANAN.md](../KEAMANAN.md) bagian 3i (R-47).

## Perubahan

- Migrasi `1140_sandi_sementara.sql`: `users.password_must_change`, `temp_password_expires_at`, `temp_password_used_at` (hanya menambah).
- `npm run aktivasi:atur-sandi -- --login <login> --sementara`: 4 kelompok x 5 karakter (sekitar 99 bit), boleh tanpa TTY, ditolak di demo. Mode lama tidak berubah, selain ikut menghapus tanda wajib ganti.
- `requireSession` menolak sesi wajib-ganti dengan 403 `PASSWORD_CHANGE_REQUIRED` kecuali rute `auth/mfa*` dan `auth/password`; izin sesi itu juga kosong. Layout `(app)` mengarahkan ke `/masuk/sandi`.
- `POST /api/v1/auth/password` dan halaman `/masuk/sandi` (juga untuk ganti biasa dari menu profil dan Pengaturan > Akun).

## Keputusan yang diambil

- **Sekali pakai** = satu kali masuk. Tab tertutup atau sesi menganggur 1 jam sebelum mengganti berarti minta sandi baru.
- Batas 24 jam berlaku juga untuk sesi yang sudah masuk tetapi belum mengganti.
- Sandi lama salah: penguncian seperti login (5 kali, bucket sendiri `pwchange:<id>` agar tidak mengunci login), antre dengan kunci advisory. Ditambah kelas batas laju `mutation`.
- Bukti MFA saat ganti sandi juga menerima kode cadangan, sama seperti verifikasi dua langkah lain.
- Ganti sandi mempertahankan sesi yang sedang dipakai dan mencabut yang lain.

## Belum dikerjakan

- Belum dicoba di server nyata atau lewat Compose (`docker` tidak dijalankan).
- `deploy/README.md` belum menyebut `--sementara` (di luar batas tugas).
- Tidak ada ganti sandi untuk mode demo (tidak ada sandi).

## Hasil uji

| Perintah | Hasil |
|---|---|
| lint, typecheck | bersih |
| `npm test` | 863 lulus |
| `test:integration` (basis data baru) | 502 lulus |
| build | lulus |
| e2e demo | 175 lulus, 7 dilewati |
| e2e P4 | 11 lulus |
