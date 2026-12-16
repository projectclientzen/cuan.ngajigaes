# P2 · Desain persistensi, akses dan alur Scalev

Dasar: [IMPLEMENTASI.md](IMPLEMENTASI.md) P2, [ERD](../ERD-NgajiGaes.md) bagian 1–3, 7, 9–10, [PRD](../PRD-NgajiGaes.md) 02–06 dan 18, [PRD frontend](../PRD-Frontend-NgajiGaes.md) 10–11. Dokumen ini adalah kontrak untuk tiga agen yang bekerja paralel di atas fondasi. Kode fondasi sudah ada dan teruji; ubah dokumen ini bila kontraknya berubah.

Prinsip: uang `bigint` rupiah, waktu `timestamptz` (UTC), tanggal bisnis WIB lewat kolom turunan `ordered_on` dan `paid_on`, ID eksternal `text`, toko yang sama dipaksa FK komposit `(store_id, …)`, tanpa ORM (`pg` + SQL), tanpa rahasia mentah di tabel.

## 1. Urutan migrasi (`app/db/migrations`)

Runner: `npm run db:migrate` (`scripts/lib/migrate.ts`). Tiap berkas satu transaksi, checksum SHA-256 di `schema_migrations`, berkas yang sudah diterapkan tidak boleh berubah atau hilang, tanpa `BEGIN/COMMIT` di dalam berkas, nomor tidak boleh ganda. Berkas belum diterapkan dijalankan menurut nama.

| Berkas | Isi | Bergantung pada |
|---|---|---|
| 0001_fondasi | `ng_set_updated_at()`, `ng_forbid_mutation()` (append-only) | tidak ada |
| 0002_toko_pengguna | stores, users, user_mfa, auth_sessions, auth_attempts | 0001 |
| 0003_katalog_akses | products, product_map, access_grants, saved_views | stores, users |
| 0004_koneksi_inbox_audit | connections, event_inbox, sync_runs, audit_log | stores, users |
| 0005_kontak_intents | contacts, identities, consent_log, intents | stores, users |
| 0006_transaksi | orders, order_items, payments, refunds, refund_lines, trigger paid_at sekali, trigger jumlah item | contacts, intents, product_map |
| 0007_change_outbox | store_revisions, change_outbox, `ng_append_outbox()`, NOTIFY | event_inbox |
| 0008_antrean_jobs | jobs | stores |
| 0009_fixture_sementara | sim_fixtures (hanya demo/test) | stores |

Rentang nomor untuk agen berikutnya, agar tidak bentrok: **0100–0199** auth/akses, **0200–0299** Scalev/rekonsiliasi, **0300–0399** SSE/live. Fondasi memakai 0001–0099.

## 2. Tabel dan kolom kunci

| Tabel | Kolom kunci | FK dan keunikan |
|---|---|---|
| stores | id uuid, **code** (kunci stabil, dipakai sesi/API/SSE), external_id (Scalev), name, currency, timezone, status | unique(code), unique(external_id) |
| users | id, login (huruf kecil), display_name, **roles text[]** (elemen pertama = peran utama), password_hash (`scrypt$…`), active, mfa_required | unique(login) |
| user_mfa | user_id, secret_enc, recovery_hashes, last_used_step | PK user_id |
| auth_sessions | id, user_id, store_id, expires_at, revoked_at, mfa_verified_at, ip_hash, user_agent_hash | FK users, stores |
| auth_attempts | bucket (pk), window_start, attempts, blocked_until | pembatas laju login |
| products | id, sku, name, price, readiness, sales_status, checklist, attributes (short, kind, color), owner_id | unique(sku) |
| product_map | product_id, store_id, external_variant_id | unique(store_id, external_variant_id), unique(store_id, product_id) |
| access_grants | user_id, store_id, product_id?, scope `store\|product\|assigned` | FK (store_id, product_id) → product_map; check scope=product ⇔ product_id; unique per (user, store, scope, produk) |
| saved_views | user_id, store_id, dataset, name, filter_spec, columns_spec | unique(user, store, dataset, name) |
| connections | store_id?, provider `scalev\|meta\|woowa`, external_account, secret_ref, webhook_secret_ref, mode `simulation\|live`, status, last_success_at | unique(store_id, id, provider); live wajib secret_ref, simulasi tidak boleh |
| event_inbox | store_id, connection_id, source, external_event_id, kind, occurred_at, received_at, applied_at, signature_valid, payload, payload_sha256, state, attempts, next_attempt_at, last_error | **unique(store_id, source, external_event_id)** dan unique(connection_id, external_event_id); FK (store_id, connection_id, source) → connections; invalid hanya boleh `quarantined/ignored` |
| sync_runs | connection_id, kind, started_at, finished_at, request_scope, page_count, cursor, watermark, row_count, errors, status | FK connections |
| audit_log | store_id?, actor_id, entity, entity_id, action, before_redacted, after_redacted, reason, at | append-only (trigger) |
| contacts | store_id, external_id, display_name, owner_id | unique(store_id, id), unique(store_id, external_id) |
| identities | contact_id, kind, namespace, lookup_hash (HMAC), value_enc, verified_at | unique(kind, namespace, lookup_hash) bila terverifikasi |
| consent_log | identity_id, purpose, status, source, proof_ref, policy_version, recorded_at | append-only; izin berlaku = baris terbaru per (identitas, tujuan) |
| intents | store_id, contact_id?, external_id, status, last_activity, sequence, recovery_ref, expires_at, item_snapshot | unique(store_id, external_id); FK (store_id, contact_id) |
| orders | store_id, contact_id?, intent_id?, external_id, ordered_at, order_status, payment_status, **paid_at**, settled_at, goods_net, invoice_total, last_event_at, ordered_on/paid_on (generated WIB), paid_at_missing (generated) | **unique(store_id, external_id)**, unique(store_id, id); FK (store_id, contact_id), (store_id, intent_id); unique parsial intent_id |
| order_items | store_id, order_id, product_id?, cost_id?, external_line, qty, line_net, unit_cost_snapshot | unique(order_id, external_line); FK (store_id, order_id), (store_id, product_id) → product_map |
| payments | store_id, order_id, external_payment_id, amount, status, paid_at, settled_at | unique(order_id, external_payment_id) |
| refunds | store_id, order_id, payment_id?, external_ref, amount, refunded_at, status, evidence_ref | unique(order_id, external_ref); FK (payment_id, order_id); confirmed ⇒ bukti dan waktu |
| refund_lines | store_id, order_id, refund_id, item_id, amount, cost_reversed | FK (refund_id, order_id), (item_id, order_id): refund dan item satu order |
| store_revisions | store_id (pk), last_revision | penghitung revisi per toko |
| change_outbox | store_id, event_id?, revision, entity_kind, entity_id, committed_at, published_at, status | **unique(store_id, revision)**; FK (store_id, event_id) → event_inbox |
| jobs | store_id?, queue, kind, payload, dedupe_key, state, run_at, attempts, max_attempts, locked_by | unique(queue, dedupe_key) bila ada |
| sim_fixtures | store_id, kind, payload | PK (store_id, kind); sementara |

## 3. Aturan integritas yang ditegakkan basis data

| Aturan | Penegak |
|---|---|
| Toko sama lintas tabel (order↔kontak/intent, item↔produk terpetakan di toko itu, payment/refund↔order, event↔koneksi↔penyedia, grant produk↔toko) | FK komposit; diuji di `tests/integration/constraint.test.ts` |
| `paid_at` ditulis sekali | trigger `ng_orders_paid_at_once` (error 23514). Pekerja memakai `paid_at = coalesce(paid_at, $1)` |
| Idempotensi webhook | unique inbox `(store_id, source, external_event_id)` |
| Jumlah `line_net` = `goods_net` bila ada item | constraint trigger tertunda (saat COMMIT) |
| Settled tanpa waktu bayar | `paid_at_missing` (kolom turunan, indeks parsial) = antrean rekonsiliasi; tidak mengubah bulan pendapatan |
| Riwayat izin dan audit append-only | trigger `ng_forbid_mutation` (55000) |
| Pekerjaan pascapembelian unik | `jobs(queue, dedupe_key)`, kunci `postpurchase:<order uuid>` |
| Revisi toko berurutan menurut commit, tanpa celah saat rollback | `ng_append_outbox` mengunci baris `store_revisions` sampai commit |
| Bulan pendapatan = tanggal bayar WIB | `orders.paid_on` |

Belum dibuat (menunggu tahap lain): cost_versions, bundle_lines, expenses, payouts, monthly_plans (P3), tabel iklan Meta (P4), deals, pipelines, flow_* (P5), messages (P6). `order_items.cost_id` belum berFK sampai cost_versions ada.

## 4. Repository dan mode

| APP_MODE | Repository | Catatan |
|---|---|---|
| demo | in-memory dari `demo.json` | tanpa PostgreSQL; hanya toko `demo` |
| test | PostgreSQL (`createPostgresRepository({ fixtures: true })`) | butuh `DATABASE_URL` atau `.pgdata/database-url`; toko `store-demo`, `store-b` |
| live | `createLiveRepository()` masih melempar | `createPostgresRepository({ fixtures: false })` siap, menolak data yang tabelnya belum ada |

Semua metode `Repository` menerima `storeId` (kode toko) dan melempar `StoreNotFoundError` untuk toko tak dikenal. Bentuk data mentah P1 (id numerik per toko) dipetakan dari urutan natural `external_variant_id` / `contacts.external_id`. Iklan, insight, tugas, parameter keuangan, target dan atribusi order masih dibaca dari `sim_fixtures`.

## 5. Pembagian modul untuk tiga agen

Semua agen: jangan mengubah migrasi 0001–0099 yang sudah diterapkan; tambah berkas baru di rentang sendiri. Tes integrasi memakai DB sementara dari `globalSetup` (`inject("seededUrl")`), jadi aman paralel. Jangan mengirim ke provider luar di mode demo/test.

| Agen | Memiliki | Tidak boleh menyentuh |
|---|---|---|
| **A · Auth + akses + isolasi toko** | `src/server/auth*`, `src/server/session.ts`, `src/server/me.ts`, `src/app/api/v1/{session,me}`, `src/app/masuk`, `src/proxy.ts`, `src/demo/users.ts` (digantikan), migrasi 01xx, `tests/integration/auth-*`, `tests/e2e` akses | repo, outbox, worker, SSE |
| **B · Scalev webhook → inbox → worker → outbox + rekonsiliasi** | `src/server/scalev/**`, `src/app/api/webhooks/scalev/**`, handler di `workers/**`, skrip replay/fixture payload sintetis, migrasi 02xx, tes integrasi pipeline | auth, SSE, UI |
| **C · SSE + UI live** | `src/app/api/v1/events/route.ts`, `src/server/live/**`, `src/features/live/**` (hook, indikator Langsung/Tertunda/Terputus), pembersihan retensi outbox, migrasi 03xx | auth inti, handler Scalev |

Ketergantungan: C hanya butuh `change_outbox` (uji dengan memanggil `appendOutbox`). B butuh `event_inbox`, `orders`, `jobs`, `appendOutbox`. A hanya butuh users/grants/sessions. Ketiganya independen sampai integrasi akhir.

## 6. Kontrak antar-modul

### 6.1 Konteks akses (A → semua)

`AuthContext` diperluas, tidak diubah namanya: `{ user: { id, login, name, initials, role, roles }, role, storeId, storeUuid, grants: { products: string[] | null, assignedOnly: boolean }, simulation, sessionId, mfaVerifiedAt }`. `storeId` = `stores.code`, **hanya berasal dari sesi/grant, tidak dari input permintaan**; pergantian toko lewat endpoint yang memvalidasi `access_grants`. Fungsi tetap: `requireSession()`, `requirePermission(perm)`; tambahan: `requireStoreAccess(ctx, storeCode)`, `requireFreshMfa(ctx, maxAgeSec)` untuk aksi sensitif. Peran efektif = `users.roles[0]`; izin dari `src/domain/permissions.ts`. Semua tulis ke `audit_log` lewat satu fungsi `audit(tx, {...})` milik A. Cache, URL unduhan bertanda dan SSE memanggil pemeriksaan toko yang sama.

### 6.2 Inbox → worker (B)

1. Webhook memverifikasi tanda tangan pada isi mentah dengan rahasia dari `connections.webhook_secret_ref` (bukan API key), lalu dalam **satu transaksi**:

```sql
insert into event_inbox (store_id, connection_id, source, external_event_id, kind, occurred_at, signature_valid, payload, payload_sha256)
values ($1,$2,'scalev',$3,$4,$5,true,$6,$7)
on conflict (store_id, source, external_event_id) do nothing returning id;
```

   Bila baris baru: `enqueue(tx, { queue: 'inbox', kind: 'event.apply', storeId, dedupeKey: 'inbox:<event id>' })`. Duplikat tetap dibalas sukses tanpa pekerjaan baru. Tanda tangan salah: simpan `quarantined` (`signature_valid=false`), jawab 401.
2. Worker (`workers/index.ts`, `registerHandler(queue, kind, fn)`, antrean `inbox|outbox|reconcile`) memuat event, membaca detail order lewat API bila payload kurang (tanpa jaringan di demo/test; adaptor sintetis), lalu **dalam satu transaksi**: kunci order (`for update`), terapkan upsert, `paid_at = coalesce(paid_at, $)`, abaikan status dari event yang `occurred_at < orders.last_event_at`, tulis `payments/refunds`, `enqueue(... dedupeKey: 'postpurchase:<order uuid>')` hanya saat paid pertama, `appendOutbox(tx, storeUuid, 'order', externalId, eventId)`, tandai event `applied`.
3. Backfill dan rekonsiliasi memakai transaksi dan kunci yang sama (`sync_runs` mencatat), tidak pernah membuat pekerjaan pesan/promosi.

### 6.3 Outbox revisi per toko (B menulis, C membaca)

- Tulis: `appendOutbox(tx, storeUuid, kind, entityId, eventId?)` (`src/server/db/outbox.ts`) di transaksi yang sama dengan perubahan data. `kind` ∈ order, payment, refund, intent, contact, target, decision, source, ad, product, pipeline, resync.
- Baca/kejar: `listOutboxSince(q, storeUuid, afterRevision, limit)` dan `outboxBounds(q, storeUuid)`.
- Sinyal: `NOTIFY ng_outbox` dengan muatan `{"store":"<uuid>","rev":<n>,"kind":"<kind>"}` dikirim PostgreSQL saat COMMIT. Satu koneksi `LISTEN` per proses web, sebarkan ke pelanggan.
- Retensi default 7 hari (asumsi); lebih lama dari itu pelanggan menerima `resync`.

### 6.4 Format SSE (C), `GET /api/v1/events`

Header `Content-Type: text/event-stream`, `Cache-Control: no-store, no-transform`, `X-Accel-Buffering: no`, `retry: 3000`. Sesi dan izin diperiksa saat tersambung dan ulang tiap 5 menit; tutup bila sesi dicabut. Toko = toko sesi. Pesan tanpa PII, hanya jenis data dan revisi (nomor order tidak dikirim). Jenis yang tidak boleh dilihat peran itu disaring.

| `event:` | `id:` | `data:` (JSON) |
|---|---|---|
| `hello` | revisi terbaru | `{"store_id":"store-demo","revision":128,"heartbeat_ms":15000,"server_time":"2026-12-15T23:59:00+07:00"}` |
| `change` | revisi tertinggi dalam paket | `{"store_id":"store-demo","from_revision":127,"revision":128,"kinds":["order","payment"],"at":"…+07:00"}` (beberapa revisi boleh digabung) |
| `heartbeat` | – | `{"revision":128,"server_time":"…"}` tiap 15 detik |
| `resync` | revisi terbaru | `{"store_id":"…","reason":"gap\|retention\|forbidden_scope","revision":130}` |

Kejar: klien menyambung dengan `Last-Event-ID` (atau `?after=<revisi>`). Server mengirim `change` untuk revisi yang terlewat; bila `after < min(revisi tersimpan) - 1` kirim `resync`. Klien: dua `heartbeat` terlewat (30 detik) → status Tertunda dan polling `GET /api/v1/overview` tiap 30 detik; saat tersambung kembali, kejar revisi, tanpa memindahkan fokus atau menduplikasi baris; panel yang terkait `kinds` mengambil ulang data dengan filter aktif.

### 6.5 Worker dan antrean

`enqueue/claim/complete/fail/requeueStale` di `src/server/db/jobs.ts`. Antrean `inbox`, `outbox`, `reconcile`. Gagal: backoff 5·2^n detik (maks 1 jam), `dead` setelah `max_attempts`. Pesan galat tidak memuat PII atau rahasia.

## 7. Keputusan dan asumsi

| Topik | Keputusan (default paling aman) |
|---|---|
| ID toko di aplikasi | `stores.code` (mis. `store-demo`); FK internal memakai UUID. Mode demo tetap `demo` |
| Kontak | Dimiliki satu toko (`store_id` wajib) agar toko-sama bisa dipaksa. Gabung profil lintas toko ditunda |
| Peran | `users.roles` global, peran utama = elemen pertama. Cakupan toko/produk/PIC ada di `access_grants` |
| Sesi | Cookie iron-session hanya membawa `auth_sessions.id`; pencabutan dilakukan di server |
| `payload` inbox | Disimpan inline (`jsonb`), bukan `payload_ref`, agar worker dapat memproses. Retensi/anonimisasi menyusul bersama kebijakan data |
| Sumber event | `event_inbox.source` + koneksi harus penyedia yang sama; unik per (toko, sumber, id event) dan per koneksi |
| Status | Kosakata order/pembayaran ditetapkan di CHECK (`unknown` untuk status tidak pasti); perluas lewat migrasi baru |
| Checkout intent | Tabel `intents` ada, tetapi fitur ditandai belum tersedia sampai event checkout terbukti dari Scalev nyata (PRD 04–05) |
| Fixture sementara | Iklan, insight, tugas, target, atribusi masih `sim_fixtures`; tidak dibaca di live |
| Rahasia | Hanya `*_secret_ref`; kunci enkripsi TOTP/identitas dari env server (agen A menetapkan nama variabel) |
| Meta | `connections.store_id` boleh kosong (satu koneksi, banyak toko) |
| Uang dari driver | `int8` kembali sebagai string; ubah dengan `toSafeInt` |
| Mode test | Wajib PostgreSQL; tidak ada jatuh diam-diam ke demo |
| Isolasi uji | Cluster sendiri di `app/.pgdata` port 54329 (sandi acak), pagar menolak `DATABASE_URL` ke localhost:5432 |
| DB per agen | Pakai `bash scripts/db-local.sh createdb <nama>` dan `DATABASE_URL=$(bash scripts/db-local.sh url <nama>)` untuk menghindari seed ulang yang saling tindih. Tes integrasi sudah memakai DB sementara sendiri |

## 8. Menjalankan

```sh
cd app
npm run db:up            # cluster 127.0.0.1:54329, DB ngajigaes_test dan ngajigaes_dev
npm run db:migrate
npm run db:seed:test     # sandi acak di .pgdata/seed-credentials.json (diabaikan git)
npm run test:integration
npm run db:down
```

Seed (deterministik): `store-demo` (995 order, 523 lunas 1–15 Des, Rp52.007.000, data sama dengan `demo.json`) dan `store-b` (40 order, 20 kontak, 3 produk; ID `NG15795` sengaja sama dengan toko demo). Pengguna: owner (kedua toko), marketing, cs, finance, viewer, `cs.b@…` (hanya store-b), `marketing.produk@…` (dua produk).
