# ERD logis NgajiGaes

15 Desember 2026 • v1.2 • Pendamping PRD. Model logis untuk ditinjau sebelum migrasi.

65 entitas dan 148 relasi. Setiap diagram menampilkan atribut inti kelompok tersebut. Entitas penghubung dari kelompok lain hanya ditampilkan namanya. Diagram utuh ada di [NgajiGaes.mmd](NgajiGaes.mmd).

PK = primary key, FK = foreign key. Ujung || berarti tepat satu, lingkaran menunjukkan opsional dan kaki bercabang berarti banyak. Label garis adalah kolom di tabel anak. idr = rupiah integer 64 bit, ts = timestamp berzona, json = struktur berversi. Atribut waktu dan nilai yang belum terjadi atau belum tersedia boleh kosong. Tiap tabel menyimpan waktu pembuatan dan pembaruan bila relevan.

## 1. Identitas dan akses

| Entitas | Satu baris menyimpan |
|---|---|
| stores | Toko milik bisnis |
| users | Akun staf |
| access_grants | Cakupan izin staf |
| saved_views | Filter dan kolom pilihan staf |
| connections | Satu koneksi penyedia |
| event_inbox | Satu event penyedia |
| sync_runs | Eksekusi API atau impor |
| audit_log | Perubahan atau akses sensitif |

```mermaid
erDiagram
    stores {
        uuid id PK
        text external_id
        text name
        text currency
        text timezone
    }
    users {
        uuid id PK
        text login
        json roles
        bool active
    }
    access_grants {
        uuid id PK
        uuid user_id FK
        uuid store_id FK
        uuid product_id FK
        text scope
    }
    saved_views {
        uuid id PK
        uuid user_id FK
        text dataset
        text name
        json filter_spec
        json columns_spec
    }
    connections {
        uuid id PK
        uuid store_id FK
        text provider
        text external_account
        text secret_ref
        text webhook_secret_ref
        json capabilities
        text mode
        text status
        ts last_success_at
    }
    event_inbox {
        uuid id PK
        uuid connection_id FK
        text external_event_id
        text kind
        ts occurred_at
        ts received_at
        ts applied_at
        text payload_ref
        text state
    }
    sync_runs {
        uuid id PK
        uuid connection_id FK
        text kind
        ts started_at
        ts finished_at
        text source_hash
        text api_version
        json request_scope
        int page_count
        text cursor
        ts watermark
        int row_count
        json errors
        text status
    }
    audit_log {
        uuid id PK
        uuid actor_id FK
        text entity
        text entity_id
        text action
        json before_redacted
        json after_redacted
        text reason
        ts at
    }
    users ||--o{ access_grants : "user_id"
    stores ||--o{ access_grants : "store_id"
    products |o--o{ access_grants : "product_id"
    users ||--o{ saved_views : "user_id"
    stores |o--o{ connections : "store_id"
    connections ||--o{ event_inbox : "connection_id"
    connections ||--o{ sync_runs : "connection_id"
    users |o--o{ audit_log : "actor_id"
```

## 2. Pelanggan dan pipeline

| Entitas | Satu baris menyimpan |
|---|---|
| contacts | Profil pelanggan satu bisnis |
| identities | Nomor, email atau ID penyedia |
| consent_log | Bukti per alamat dan tujuan |
| intents | Satu percobaan checkout |
| offers | Aturan produk asal ke tujuan |
| deals | Satu peluang bisnis |
| stage_history | Satu perpindahan tahap |
| tasks | Tugas atau catatan CS |

```mermaid
erDiagram
    contacts {
        uuid id PK
        text display_name
        uuid owner_id FK
        ts first_seen
    }
    identities {
        uuid id PK
        uuid contact_id FK
        text kind
        text namespace
        text lookup_hash
        text value_enc
        ts verified_at
    }
    consent_log {
        uuid id PK
        uuid identity_id FK
        text purpose
        text status
        text source
        text proof_ref
        text policy_version
        ts recorded_at
    }
    intents {
        uuid id PK
        uuid store_id FK
        uuid contact_id FK
        text external_id
        text status
        ts last_activity
        int sequence
        text recovery_ref
        ts expires_at
        json item_snapshot
    }
    offers {
        uuid id PK
        uuid source_id FK
        uuid target_id FK
        text kind
        int priority
        int delay_hours
        int valid_hours
        json terms
        bool active
    }
    deals {
        uuid id PK
        uuid store_id FK
        uuid contact_id FK
        uuid owner_id FK
        uuid intent_id FK
        uuid origin_order_id FK
        uuid offer_id FK
        uuid result_order_id FK
        uuid pipeline_id FK
        text stage
        idr potential
        ts opened_at
        ts closed_at
        text loss_reason
    }
    stage_history {
        uuid id PK
        uuid deal_id FK
        uuid actor_id FK
        uuid event_id FK
        uuid flow_history_id FK
        text previous_stage
        text next_stage
        ts changed_at
        text reason
    }
    tasks {
        uuid id PK
        uuid deal_id FK
        uuid contact_id FK
        uuid suggestion_id FK
        uuid assignee_id FK
        text kind
        ts due_at
        text status
        text note
    }
    users |o--o{ contacts : "owner_id"
    contacts ||--o{ identities : "contact_id"
    identities ||--o{ consent_log : "identity_id"
    stores ||--o{ intents : "store_id"
    contacts |o--o{ intents : "contact_id"
    products ||--o{ offers : "source_id"
    products ||--o{ offers : "target_id"
    stores ||--o{ deals : "store_id"
    contacts ||--o{ deals : "contact_id"
    users |o--o{ deals : "owner_id"
    intents |o--o| deals : "intent_id"
    orders |o--o{ deals : "origin_order_id"
    offers |o--o{ deals : "offer_id"
    orders |o--o| deals : "result_order_id"
    pipelines ||--o{ deals : "pipeline_id"
    deals ||--o{ stage_history : "deal_id"
    users |o--o{ stage_history : "actor_id"
    event_inbox |o--o{ stage_history : "event_id"
    flow_history |o--o{ stage_history : "flow_history_id"
    deals |o--o{ tasks : "deal_id"
    contacts |o--o{ tasks : "contact_id"
    suggestions |o--o{ tasks : "suggestion_id"
    users ||--o{ tasks : "assignee_id"
```

## 3. Transaksi dan produk

| Entitas | Satu baris menyimpan |
|---|---|
| products | Satu SKU atau varian internal |
| product_map | Pemetaan varian toko |
| bundle_lines | Keanggotaan produk bundel |
| cost_versions | Tarif HPP berlaku per SKU |
| orders | Pesanan toko termasuk belum lunas |
| order_items | Baris barang historis |
| payments | Percobaan pembayaran |
| refunds | Bukti pengembalian dana |
| refund_lines | Alokasi refund per item |

```mermaid
erDiagram
    products {
        uuid id PK
        text sku
        text name
        idr price
        text readiness
        text sales_status
        json checklist
        uuid owner_id FK
    }
    product_map {
        uuid id PK
        uuid product_id FK
        uuid store_id FK
        text external_variant_id
    }
    bundle_lines {
        uuid id PK
        uuid bundle_id FK
        uuid component_id FK
        int quantity
    }
    cost_versions {
        uuid id PK
        uuid product_id FK
        ts effective_at
        idr unit_cost
        uuid approved_by FK
    }
    orders {
        uuid id PK
        uuid store_id FK
        uuid contact_id FK
        uuid intent_id FK
        text external_id
        ts created_at
        text order_status
        text payment_status
        ts paid_at
        ts settled_at
        idr goods_net
        idr invoice_total
        ts due_at
        text pay_ref
    }
    order_items {
        uuid id PK
        uuid order_id FK
        uuid product_id FK
        uuid cost_id FK
        text external_line
        int qty
        idr line_net
        idr unit_cost_snapshot
        ts access_at
    }
    payments {
        uuid id PK
        uuid order_id FK
        text external_payment_id
        idr amount
        text status
        ts paid_at
        ts settled_at
    }
    refunds {
        uuid id PK
        uuid order_id FK
        uuid payment_id FK
        text external_ref
        idr amount
        ts refunded_at
        text status
    }
    refund_lines {
        uuid id PK
        uuid refund_id FK
        uuid item_id FK
        idr amount
        idr cost_reversed
    }
    users |o--o{ products : "owner_id"
    products ||--o{ product_map : "product_id"
    stores ||--o{ product_map : "store_id"
    products ||--o{ bundle_lines : "bundle_id"
    products ||--o{ bundle_lines : "component_id"
    products ||--o{ cost_versions : "product_id"
    users ||--o{ cost_versions : "approved_by"
    stores ||--o{ orders : "store_id"
    contacts |o--o{ orders : "contact_id"
    intents |o--o| orders : "intent_id"
    orders ||--o{ order_items : "order_id"
    products |o--o{ order_items : "product_id"
    cost_versions |o--o{ order_items : "cost_id"
    orders ||--o{ payments : "order_id"
    orders ||--o{ refunds : "order_id"
    payments |o--o{ refunds : "payment_id"
    refunds ||--o{ refund_lines : "refund_id"
    order_items ||--o{ refund_lines : "item_id"
```

## 4. Keuangan dan target

| Entitas | Satu baris menyimpan |
|---|---|
| expenses | Biaya usaha atau transaksi |
| payouts | Pencairan dari penyedia |
| payout_lines | Rincian mutasi bertanda |
| balance_snapshots | Saldo aktual dari sumber |
| monthly_plans | Versi target dan pagu |

```mermaid
erDiagram
    expenses {
        uuid id PK
        uuid store_id FK
        uuid order_id FK
        uuid product_id FK
        text category
        idr amount
        date booked_on
        text external_ref
        text evidence_ref
    }
    payouts {
        uuid id PK
        uuid store_id FK
        text external_ref
        ts requested_at
        ts transferred_at
        ts bank_received_at
        idr amount_net
        text status
    }
    payout_lines {
        uuid id PK
        uuid payout_id FK
        uuid payment_id FK
        uuid refund_id FK
        uuid expense_id FK
        text kind
        idr amount_signed
    }
    balance_snapshots {
        uuid id PK
        uuid connection_id FK
        ts as_of
        idr available
        idr pending
    }
    monthly_plans {
        uuid id PK
        uuid store_id FK
        uuid product_id FK
        date month
        text basis
        idr revenue_goal
        idr spend_limit
        idr test_limit
        json day_weights
        int version
        uuid approved_by FK
    }
    stores |o--o{ expenses : "store_id"
    orders |o--o{ expenses : "order_id"
    products |o--o{ expenses : "product_id"
    stores ||--o{ payouts : "store_id"
    payouts ||--o{ payout_lines : "payout_id"
    payments |o--o{ payout_lines : "payment_id"
    refunds |o--o{ payout_lines : "refund_id"
    expenses |o--o{ payout_lines : "expense_id"
    connections ||--o{ balance_snapshots : "connection_id"
    stores |o--o{ monthly_plans : "store_id"
    products |o--o{ monthly_plans : "product_id"
    users ||--o{ monthly_plans : "approved_by"
```

## 5. Otomatisasi dan pesan

| Entitas | Satu baris menyimpan |
|---|---|
| segments | Versi filter audiens |
| templates | Versi naskah dan kategori |
| workflows | Versi alur atau broadcast |
| steps | Blok visual per versi |
| runs | Satu pelaksanaan alur |
| recipients | Calon penerima saat persetujuan |
| messages | Satu pesan logis per langkah |
| message_events | Percobaan, balasan atau bukti status |

```mermaid
erDiagram
    segments {
        uuid id PK
        text name
        int version
        json filter_spec
        uuid creator_id FK
    }
    templates {
        uuid id PK
        uuid connection_id FK
        text external_ref
        text purpose
        int version
        text body
        text status
    }
    workflows {
        uuid id PK
        uuid pipeline_id FK
        uuid store_id FK
        uuid segment_id FK
        uuid offer_id FK
        uuid connection_id FK
        text trigger_kind
        json rules
        ts published_at
        int version
        text mode
        uuid author_id FK
        uuid approved_by FK
        text status
    }
    steps {
        uuid id PK
        uuid workflow_id FK
        uuid template_id FK
        text step_key
        text kind
        text label
        int x
        int y
        json config
    }
    runs {
        uuid id PK
        uuid workflow_id FK
        text trigger_key
        uuid event_id FK
        ts approved_at
        ts scheduled_at
        text state
    }
    recipients {
        uuid id PK
        uuid run_id FK
        uuid identity_id FK
        uuid deal_id FK
        uuid consent_id FK
        text state
        text exclusion
    }
    messages {
        uuid id PK
        uuid recipient_id FK
        uuid step_id FK
        uuid token_id FK
        text dedup_key
        ts scheduled_at
        text provider_ref
        text status
        ts checked_at
        ts accepted_at
    }
    message_events {
        uuid id PK
        uuid message_id FK
        uuid identity_id FK
        uuid connection_id FK
        text event_key
        text kind
        ts occurred_at
        text reason
    }
    users ||--o{ segments : "creator_id"
    connections ||--o{ templates : "connection_id"
    pipelines ||--o{ workflows : "pipeline_id"
    stores ||--o{ workflows : "store_id"
    segments |o--o{ workflows : "segment_id"
    offers |o--o{ workflows : "offer_id"
    connections |o--o{ workflows : "connection_id"
    users ||--o{ workflows : "author_id"
    users |o--o{ workflows : "approved_by"
    workflows ||--o{ steps : "workflow_id"
    templates |o--o{ steps : "template_id"
    workflows ||--o{ runs : "workflow_id"
    event_inbox |o--o{ runs : "event_id"
    runs ||--o{ recipients : "run_id"
    identities ||--o{ recipients : "identity_id"
    deals |o--o{ recipients : "deal_id"
    consent_log |o--o{ recipients : "consent_id"
    recipients ||--o{ messages : "recipient_id"
    steps ||--o{ messages : "step_id"
    flow_tokens |o--o{ messages : "token_id"
    messages |o--o{ message_events : "message_id"
    identities ||--o{ message_events : "identity_id"
    connections ||--o{ message_events : "connection_id"
```

## 6. Iklan dan eksperimen

| Entitas | Satu baris menyimpan |
|---|---|
| ads | Satu iklan Meta dengan ID stabil |
| ad_insights | Satu iklan pada satu hari akun |
| ad_allocations | Pembagian belanja harian |
| budgets | Riwayat pengaturan anggaran |
| touches | Satu interaksi teramati |
| credits | Kredit akuisisi atau bantuan pesan |
| experiments | Satu pengujian |
| experiment_ads | Iklan yang diuji |
| rules | Versi kriteria evaluasi |
| suggestions | Kesimpulan dari data tersimpan |
| decisions | Keputusan dan hasil evaluasi |

```mermaid
erDiagram
    ads {
        uuid id PK
        uuid adset_id FK
        text ad_ext
        text name
        text status
        ts first_seen_at
        ts last_seen_at
    }
    ad_insights {
        uuid id PK
        uuid ad_id FK
        uuid source_run_id FK
        text source_kind
        date report_date
        decimal spend
        text currency
        int impressions
        int link_clicks
        ts observed_at
    }
    ad_allocations {
        uuid id PK
        uuid insight_id FK
        uuid rule_id FK
        uuid store_id FK
        uuid product_id FK
        decimal share
        text method
    }
    budgets {
        uuid id PK
        uuid account_id FK
        text entity_level
        text external_id
        text source_kind
        ts effective_at
        decimal daily_limit
        decimal lifetime_limit
        text currency
    }
    touches {
        uuid id PK
        uuid contact_id FK
        uuid intent_id FK
        uuid ad_id FK
        uuid message_id FK
        text source
        json utm
        text click_ref
        text evidence_kind
        text match_status
        ts touched_at
    }
    credits {
        uuid id PK
        uuid order_id FK
        uuid touch_id FK
        uuid deal_id FK
        text kind
        text rule_version
        text basis
    }
    experiments {
        uuid id PK
        uuid product_id FK
        uuid owner_id FK
        text hypothesis
        text kind
        ts starts_at
        ts ends_at
        idr spend_cap
        idr loss_limit
        idr target_cpa
        json min_evidence
        text status
        text verdict
    }
    experiment_ads {
        uuid id PK
        uuid experiment_id FK
        uuid ad_id FK
        text arm
    }
    rules {
        uuid id PK
        uuid product_id FK
        int version
        json thresholds
        ts active_from
        uuid approved_by FK
    }
    suggestions {
        uuid id PK
        uuid rule_id FK
        uuid ad_id FK
        uuid experiment_id FK
        uuid product_id FK
        ts evaluated_at
        json evidence
        text action
        int priority
    }
    decisions {
        uuid id PK
        uuid suggestion_id FK
        uuid actor_id FK
        text decision
        text reason
        json actual_change
        ts applied_at
        ts review_at
        json outcome
    }
    ad_sets ||--o{ ads : "adset_id"
    ads ||--o{ ad_insights : "ad_id"
    sync_runs ||--o{ ad_insights : "source_run_id"
    ad_product_rules |o--o{ ad_allocations : "rule_id"
    stores ||--o{ ad_allocations : "store_id"
    ad_insights ||--o{ ad_allocations : "insight_id"
    products ||--o{ ad_allocations : "product_id"
    ad_accounts ||--o{ budgets : "account_id"
    contacts |o--o{ touches : "contact_id"
    intents |o--o{ touches : "intent_id"
    ads |o--o{ touches : "ad_id"
    messages |o--o{ touches : "message_id"
    orders ||--o{ credits : "order_id"
    touches |o--o{ credits : "touch_id"
    deals |o--o{ credits : "deal_id"
    products ||--o{ experiments : "product_id"
    users ||--o{ experiments : "owner_id"
    experiments ||--o{ experiment_ads : "experiment_id"
    ads ||--o{ experiment_ads : "ad_id"
    products |o--o{ rules : "product_id"
    users ||--o{ rules : "approved_by"
    rules ||--o{ suggestions : "rule_id"
    ads |o--o{ suggestions : "ad_id"
    experiments |o--o{ suggestions : "experiment_id"
    products |o--o{ suggestions : "product_id"
    suggestions ||--o{ decisions : "suggestion_id"
    users ||--o{ decisions : "actor_id"
```

## 7. Editor, eksekusi dan pembaruan layar

| Entitas | Satu baris menyimpan |
|---|---|
| pipelines | Identitas alur lintas versi |
| flow_edges | Koneksi dan syarat cabang |
| flow_tokens | Posisi satu peserta per eksekusi |
| flow_history | Hasil satu langkah |
| contact_tags | Tag operasional per pelanggan dan toko |
| change_outbox | Sinyal pembaruan setelah transaksi |
| ad_sources | Sumber Meta atau pengecualian CSV terbatas |

```mermaid
erDiagram
    pipelines {
        uuid id PK
        uuid store_id FK
        text name
        text kind
        text status
        uuid owner_id FK
    }
    flow_edges {
        uuid id PK
        uuid workflow_id FK
        uuid from_step_id FK
        uuid to_step_id FK
        text port
        text label
        json condition
        int priority
    }
    flow_tokens {
        uuid id PK
        uuid run_id FK
        uuid deal_id FK
        uuid recipient_id FK
        uuid current_step_id FK
        text participant_key
        text state
        text wait_kind
        ts resume_at
        text wait_key
        int revision
    }
    flow_history {
        uuid id PK
        uuid token_id FK
        uuid step_id FK
        uuid edge_id FK
        uuid event_id FK
        ts entered_at
        ts left_at
        text result
        text reason
    }
    contact_tags {
        uuid id PK
        uuid contact_id FK
        uuid store_id FK
        text name
        ts assigned_at
    }
    change_outbox {
        uuid id PK
        uuid store_id FK
        uuid event_id FK
        int revision
        text entity_kind
        text entity_id
        ts committed_at
        ts published_at
        text status
    }
    ad_sources {
        uuid id PK
        uuid account_id FK
        text metric_group
        date starts_on
        date ends_on
        text source_kind
        uuid approved_by FK
        text reason
        ts verified_at
    }
    stores ||--o{ pipelines : "store_id"
    users ||--o{ pipelines : "owner_id"
    workflows ||--o{ flow_edges : "workflow_id"
    steps ||--o{ flow_edges : "from_step_id"
    steps ||--o{ flow_edges : "to_step_id"
    runs ||--o{ flow_tokens : "run_id"
    deals |o--o{ flow_tokens : "deal_id"
    recipients |o--o{ flow_tokens : "recipient_id"
    steps ||--o{ flow_tokens : "current_step_id"
    flow_tokens ||--o{ flow_history : "token_id"
    steps ||--o{ flow_history : "step_id"
    flow_edges |o--o{ flow_history : "edge_id"
    event_inbox |o--o{ flow_history : "event_id"
    contacts ||--o{ contact_tags : "contact_id"
    stores ||--o{ contact_tags : "store_id"
    stores ||--o{ change_outbox : "store_id"
    event_inbox |o--o{ change_outbox : "event_id"
    ad_accounts ||--o{ ad_sources : "account_id"
    users ||--o{ ad_sources : "approved_by"
```

## 8. Meta Ads Insights dan rekonsiliasi

| Entitas | Satu baris menyimpan |
|---|---|
| ad_accounts | Akun iklan yang diizinkan |
| ad_campaigns | Kampanye milik satu akun |
| ad_sets | Ad set milik satu kampanye |
| ad_creative_history | Riwayat materi yang benar-benar teridentifikasi |
| ad_period_metrics | Jangkauan dan frekuensi pada tingkat dan periode tertentu |
| ad_reconciliations | Hasil perbandingan dengan Ads Manager |
| ad_store_links | Cakupan akun iklan dan toko yang diizinkan |
| ad_product_rules | Pemetaan iklan ke produk untuk pembagian belanja |
| ad_sync_windows | Kelengkapan pengambilan per akun dan jenis laporan |

```mermaid
erDiagram
    ad_accounts {
        uuid id PK
        uuid connection_id FK
        text account_ext
        text name
        text timezone_name
        text currency
        text status
        ts last_complete_at
        bool enabled
    }
    ad_campaigns {
        uuid id PK
        uuid account_id FK
        text campaign_ext
        text name
    }
    ad_sets {
        uuid id PK
        uuid campaign_id FK
        text adset_ext
        text name
    }
    ad_creative_history {
        uuid id PK
        uuid ad_id FK
        text creative_ext
        text display_name
        ts valid_from
        ts valid_to
        uuid source_run_id FK
    }
    ad_period_metrics {
        uuid id PK
        uuid account_id FK
        text level
        text entity_ext
        date starts_on
        date ends_on
        text filter_hash
        int reach
        decimal frequency
        uuid source_run_id FK
        ts observed_at
    }
    ad_reconciliations {
        uuid id PK
        uuid account_id FK
        uuid source_run_id FK
        date starts_on
        date ends_on
        text currency
        decimal expected_spend
        decimal actual_spend
        json discrepancies
        text status
        uuid reviewer_id FK
        ts reviewed_at
        text evidence_ref
    }
    ad_store_links {
        uuid id PK
        uuid account_id FK
        uuid store_id FK
        date starts_on
        date ends_on
    }
    ad_product_rules {
        uuid id PK
        uuid store_id FK
        uuid ad_id FK
        uuid product_id FK
        date starts_on
        date ends_on
        decimal share
        uuid approved_by FK
    }
    ad_sync_windows {
        uuid id PK
        uuid account_id FK
        uuid source_run_id FK
        text report_kind
        date starts_on
        date ends_on
        text params_hash
        text status
        ts completed_at
        ts published_at
    }
    connections ||--o{ ad_accounts : "connection_id"
    ad_accounts ||--o{ ad_campaigns : "account_id"
    ad_campaigns ||--o{ ad_sets : "campaign_id"
    ads ||--o{ ad_creative_history : "ad_id"
    sync_runs ||--o{ ad_creative_history : "source_run_id"
    ad_accounts ||--o{ ad_period_metrics : "account_id"
    sync_runs ||--o{ ad_period_metrics : "source_run_id"
    ad_accounts ||--o{ ad_reconciliations : "account_id"
    sync_runs ||--o{ ad_reconciliations : "source_run_id"
    users |o--o{ ad_reconciliations : "reviewer_id"
    ad_accounts ||--o{ ad_store_links : "account_id"
    stores ||--o{ ad_store_links : "store_id"
    stores ||--o{ ad_product_rules : "store_id"
    ads ||--o{ ad_product_rules : "ad_id"
    products ||--o{ ad_product_rules : "product_id"
    users ||--o{ ad_product_rules : "approved_by"
    ad_accounts ||--o{ ad_sync_windows : "account_id"
    sync_runs ||--o{ ad_sync_windows : "source_run_id"
```

## 9. Batas integritas dan indeks untuk implementasi

- **Cakupan.** Satu basis data per bisnis dalam rancangan awal. Entitas global dibaca menurut izin. Bila induk dan anak mempunyai toko, FK komposit atau validasi transaksi wajib menjamin toko yang sama. Periksa akses ulang pada setiap permintaan, termasuk signed download. Jangan menyimpan credential mentah di tabel.
- **Kunci unik sumber.** stores(external_id), event_inbox(connection_id, external_event_id), product_map(store_id, external_variant_id), intents(store_id, external_id), orders(store_id, external_id), order_items(order_id, external_line), payments(order_id, external_payment_id), refunds(order_id, external_ref), payouts(store_id, external_ref). Gunakan ID stabil atau kunci deterministik terdokumentasi, bukan nama pembeli.
- **Identitas.** Normalisasi nomor Indonesia ke E.164 dan email sesuai kebijakan. Unik pada identities(kind, namespace, lookup_hash) setelah verifikasi. Gunakan HMAC berkunci untuk pencarian dan simpan nilai terenkripsi. Jika nomor dipakai bersama, tahan penggabungan profil dan promosi hingga ada konfirmasi. Gunakan blokir pada alamat tujuan lintas profil. Sumber izin paling baru yang sah berlaku, pencabutan menang bila waktunya sama. Identitas tanpa kontak terverifikasi tidak boleh dipakai kirim.
- **Hubungan opsional.** Satu intent punya maksimal satu order dan satu peluang. Gunakan indeks unik parsial untuk orders.intent_id, deals.intent_id dan deals.result_order_id jika terisi. result_order_id diisi sejak order terkait terbentuk, menang hanya setelah lunas. Pastikan referensi intent pada order dan kartu konsisten. Satu order asal boleh memicu banyak peluang lanjutan dengan UNIQUE(origin_order_id, offer_id) untuk penawaran yang sama. Kartu akuisisi tidak punya order asal. Alur B wajib punya offer dan asal yang lunas. Cegah order asal sama dengan order hasil.
- **Pembayaran.** Jumlah percobaan pembayaran tidak mewakili jumlah order. Gunakan satu transaksi atomik untuk menetapkan paid_at pertama dan membuat pekerjaan pascapembelian unik. Bila hanya status settled yang diketahui, ambil waktu bayar dari sumber atau masukkan ke antrean rekonsiliasi. Jangan mengubah bulan pendapatan hanya karena dana cair.
- **Harga dan biaya.** SKU unik, versi HPP unik per produk dan tanggal mulai. Larang siklus bundel. Jumlah line_net sama dengan goods_net. Bagi diskon order proporsional terhadap nilai sebelum diskon, sisakan pembulatan pada baris terbesar. Refund dan pembalikan biaya memerlukan bukti. Jumlah alokasi refund sama dengan nilai refund barang dan tidak melebihi bagian barang yang dibayar. Alokasi fee per item untuk analisis proporsional, tanpa menambah expense kedua.
- **Pencairan.** payout_lines mencatat satu sumber mutasi per baris sesuai jenis, termasuk potongan bertanda negatif. Jumlah mutasi sama dengan amount_net. Jangan kurangi fee dari laba dua kali. Validasi jumlah yang terpakai pada seluruh pencairan parsial. Saldo penyedia merupakan snapshot dan tidak ditambahkan antarhari.
- **Rencana.** UNIQUE untuk bulan, cakupan toko/produk, basis dan versi dengan NULL diperlakukan sama pada cakupan global. Hanya versi terakhir disetujui yang aktif. Bulan disimpan sebagai tanggal 1 WIB. Bobot harus berjumlah 1. Pisahkan perhitungan induk dan alokasi anak.
- **Pengiriman.** Unik runs(workflow_id, trigger_key), recipients(run_id, identity_id), steps(workflow_id, step_key), messages(dedup_key) serta message_events(connection_id, event_key). Kunci pesan diturunkan dari pemicu bisnis, penerima ternormalisasi, tujuan dan langkah logis, tetap sama saat retry. Kunci pengiriman per nomor dan periksa ulang eligibility saat dispatch. Gunakan outbox transaksional. Simpan percobaan dan respons terpisah, termasuk status tidak diketahui. Tidak ada jaminan exactly-once di sisi penyedia tanpa dukungan idempotensi eksternal.
- **Iklan.** Satu fakta per iklan dan hari akun. Jumlah share di ad_allocations maksimal 1 per insight. Tampilkan sisa biaya belum dialokasikan. Hindari rangkap komitmen belanja tes. Aturan khusus Meta ada di bagian 11.
- **Atribusi.** Indeks unik parsial credits(order_id) untuk jenis primary. Izinkan assist terpisah dengan keunikan order, touch dan jenis. Jangan join seluruh credits, payments, refunds dan order_items sekaligus ke total uang. Agregasikan per order sebelum join. Produk terlaris dihitung pada baris item bersih. Tampilkan item yang belum terpetakan dalam kelompok tersendiri.
- **Pemantauan.** Indeks untuk orders(store_id, paid_at), intents(store_id, status, last_activity), deals(owner_id, stage), tasks(assignee_id, status, due_at), consent_log(identity_id, purpose, recorded_at), messages(status, scheduled_at) dan ad_insights(ad_id, starts_on). Jaga riwayat persetujuan, status dan keputusan tetap append-only dengan referensi bukti terlindungi. Tes isolasi peran dan toko.

## 10. Kontrak versi dan pemrosesan

- **Versi.** UNIQUE(pipeline_id, version) untuk workflows. Maksimal satu versi aktif per pipeline, toko sama dengan induk. Draf dapat diedit. Kunci konfigurasi, segmen, template, penawaran dan koordinat pada versi yang sudah disetujui. Versi lama tetap dapat dibaca oleh runs lama. Pemulihan versi mengubah pilihan untuk pemicu baru dengan audit. Mode simulasi diisolasi dari antrean produksi.
- **Diagram.** steps.kind terdiri dari trigger, condition, wait, message, task, tag, stage, offer dan end. Gunakan config tervalidasi per jenis, tanpa kode bebas. Hanya message boleh dan wajib memiliki template. Hubungkan kedua ujung flow_edges ke versi yang sama melalui FK komposit. UNIQUE(workflow_id, from_step_id, port). Tolak siklus, cabang tanpa tujuan, blok tak terjangkau, timer tanpa batas dan penautan ke alur lain yang dapat memicu ulang tanpa batas. Tentukan jalur penanganan jika data syarat tidak tersedia.
- **Peserta.** UNIQUE(run_id, participant_key) di flow_tokens. Run mengunci versi, satu token per peserta. Dalam alur CRM gunakan deal_id, dalam broadcast gunakan recipient_id, keduanya wajib konsisten bila ada. current_step_id, langkah pesan dan riwayat harus satu versi dengan run. Satu event bisnis yang masuk ulang tidak boleh memulai run kedua setelah pergantian versi. Gunakan kunci unik lintas versi berbasis pipeline, jenis pemicu dan ID bisnis stabil dalam transaksi pembuatan run.
- **Penjadwalan.** Indeks flow_tokens(state, resume_at) dan (wait_kind, wait_key). Saat timer atau event datang, kunci token dan periksa revision, versi, status pause, penghentian, pembayaran serta izin terkini. Dalam satu transaksi tulis flow_history, perbarui token, catat tugas atau pesan unik dan tambah change_outbox. Jangan menyalin payload pelanggan ke riwayat. Pekerja yang kalah dalam perebutan token membaca ulang posisi. Callback tanpa ID stabil memerlukan deduplikasi yang diuji sebelum dipakai sebagai pemicu.
- **Layar.** UNIQUE(store_id, revision) di change_outbox. Urutkan revisi per toko saat commit. Terbitkan pemberitahuan minimal tanpa informasi pribadi setelah commit. Periksa izin saat berlangganan dan ketika membaca ulang. Bila revisi tertinggal di luar masa simpan, tarik snapshot sesuai filter. Catat latensi dari event_inbox.received_at hingga render melalui telemetri uji anonim. Webhook dan histori API berbagi kunci transaksi. Backfill tidak menjalankan pesan atau pekerjaan promosi historis.

## 11. Kontrak Meta yang wajib dipenuhi

**Sumber kebenaran.** Meta Ads Insights memasok pengeluaran dan penayangan. Scalev memasok order, konfirmasi pembayaran dan refund yang sudah diverifikasi. WooWa memasok riwayat komunikasi. Jangan menyamakan advertiser.id, fb_pixel_ids atau sinyal klik halaman Scalev dengan ad_id Meta.

### 11.1 Identitas dan hak akses

- Simpan ID eksternal sebagai teks. account_ext menyimpan digit ID akun tanpa awalan act_. Gunakan awalan hanya saat membangun path Meta. UNIQUE(account_ext), UNIQUE(account_id, campaign_ext), UNIQUE(campaign_id, adset_ext), UNIQUE(adset_id, ad_ext). Di dalam satu akun, larang dua induk untuk ID eksternal iklan atau ad set yang sama. Jika konflik, karantina baris sampai terverifikasi. Perubahan nama tidak membuat identitas baru.
- Satu koneksi provider meta dapat memuat beberapa akun. Simpan token hanya sebagai secret_ref di connections. Rotasi rahasia mempertahankan akun dan sejarah iklan. Jangan masukkan nilai token ke riwayat, URL, pesan kesalahan atau respons frontend.
- ad_store_links membatasi cakupan baca, tidak mengalokasikan uang. Jika akun mencakup lebih dari satu toko, laporan per toko hanya boleh memuat bagian yang sudah dialokasikan sah melalui pemetaan produk dan toko. Jika SKU sama ada di dua toko, gunakan store_id pada aturan alokasi untuk membedakannya. Tanpa bukti, alokasikan ke kelompok bisnis belum terpetakan. Hanya pengguna dengan akses lingkup penuh dapat melihat keseluruhan akun.
- ad_creative_history hanya diisi jika metadata materi terverifikasi. Interval mulai inklusif, akhir eksklusif. Jika materi berubah dalam sehari tanpa rincian statistik per materi, beri label campuran. Jangan membebankan total hari yang sama ke dua materi. Status iklan dan pagu boleh kosong bila belum ada sumber konfigurasi.

### 11.2 Statistik, rentang dan uang

- UNIQUE(ad_id, report_date) di ad_insights untuk laporan baku harian tanpa breakdown. Gunakan upsert, termasuk koreksi turun. Satu-satunya basis belanja adalah jumlah spend harian. Nama kampanye, versi materi, run, mata uang atau nama file CSV tidak membentuk kunci baru. Simpan perubahan lama di audit_log.
- ad_period_metrics unik menurut account_id, level, entity_ext, starts_on, ends_on, filter_hash. Level adalah account, campaign, adset atau ad. Validasi ID target dan kepemilikannya. Rentang tanggal inklusif. Hash mencakup filter kanonis, tanpa kredensial. Reach dan frequency diambil langsung pada tingkat dan rentang target. Jika permintaan tidak mencakup filter produk secara tepat, nilai tidak tersedia.
- Gunakan decimal presisi tetap untuk nominal eksternal dan rate. Konversi ke satuan laporan IDR dengan aturan pembulatan terdokumentasi setelah agregasi. Simpan hari menurut timezone_name akun, simpan waktu sinkron UTC dan tampilkan jam WIB. Tahan penggabungan akun berbeda mata uang atau batas hari sampai ada kebijakan konversi yang disetujui. Jangan memindahkan tanggal laporan harian hanya dengan mengganti zona.
- ad_product_rules berlaku per iklan, toko, produk dan rentang. Cegah tumpang tindih untuk kombinasi yang sama. Jumlah bobot seluruh kombinasi aktif per hari maksimal 1. ad_allocations adalah hasil aktual pada hari tersebut. Simpan referensi aturan bila ada. Sisakan kelebihan pembulatan di baris terbesar. Biaya yang belum dialokasikan tetap dihitung satu kali di tingkat bisnis.
- budgets mencatat batas harian atau seumur kampanye, sesuai sumber konfigurasi atau input resmi. Pagu internal berasal dari monthly_plans. Jangan mengambil pagu dari spend. Nilai konversi versi platform tidak dibutuhkan untuk CPA paid dan ROAS internal.

### 11.3 Pemuatan, kegagalan dan pengujian

- sync_runs mencatat setiap upaya. ad_sync_windows mencatat jendela per akun dan jenis daily, period atau reconciliation. UNIQUE(source_run_id, account_id, report_kind, starts_on, ends_on, params_hash). Simpan parameter yang disaring. Cursor sementara hanya di server, tanpa URL utuh dengan token.
- Tahap kerja dimulai dengan mengambil semua halaman ke area sementara. Validasi identitas, periode, jumlah halaman, duplikat, kode mata uang dan nilai sebelum menulis satu transaksi atomik. Baris lama yang hilang dari respons baru ditandai sebagai selisih dan diperiksa ulang sebelum penghapusan atau penggantian. Saat gagal, simpan status partial atau failed dan biarkan snapshot berhasil terakhir tetap aktif.
- Perbarui ad_accounts.last_complete_at hanya ketika laporan harian berjalan lengkap diterbitkan. Gunakan waktu terpisah untuk laporan rentang. Batasi satu pekerja pada akun, jenis dan rentang bertumpang tindih. Abaikan hasil lama yang datang terlambat. Indeks utama untuk ad_insights(report_date, ad_id), ad_sync_windows(account_id, report_kind, completed_at), ad_reconciliations(account_id, ends_on) dan touches(ad_id, touched_at).
- ad_sources memilih meta_api secara normal. csv_recovery hanya untuk jendela yang disetujui pemilik, dengan alasan dan bukti. Setelah Meta pulih, cocokkan data dan ganti nilai sementara secara atomik. Satu sumber aktif per akun, kelompok metrik dan hari. Rekonsiliasi terselesaikan memerlukan reviewer dan bukti.
- touches menyimpan bukti klik dan hasil kecocokan. Hanya jejak terverifikasi yang mendapat kredit paid pada tingkat iklan. UTM tanpa bukti waktu klik tetap boleh dilaporkan sebagai atribusi checkout terpisah. Jangan menyimpulkan waktu klik dari waktu pembayaran. Biaya harus tetap masuk meski tidak ada kecocokan order.

### 11.4 Perubahan dari model 1.1

Pertahankan ID internal ads saat memisahkan akun, kampanye dan ad set. Pindahkan creative_ext ke riwayat jika sumber dapat dibuktikan. Pisahkan baris harian lama dari laporan rentang sebelum membuat indeks unik baru. Karantina benturan dan simpan salinan sebelum migrasi. Verifikasi jumlah belanja per akun dan hari, tautan eksperimen, keputusan dan kredit. Arsipkan field lama setelah hasil cocok.
