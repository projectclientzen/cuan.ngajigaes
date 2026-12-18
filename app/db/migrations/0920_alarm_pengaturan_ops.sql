-- 0920 · Alarm aktif ke pemilik (PRD 18, Fase A2): pengaturan operasi, detak worker, status dan riwayat alarm.
-- Tidak menyimpan rahasia: kanal memakai referensi rahasia (secret_ref) yang nilainya ada di server.

-- Pengaturan operasi berversi per kunci (mis. alerts.config, retention.policy). `decision` menandai apakah nilai masih
-- usulan (menunggu keputusan pemilik) atau sudah diputuskan. Nilai bawaan ada di kode; baris dibuat saat pemilik memutuskan.
create table ops_settings (
  key        text primary key check (key ~ '^[a-z]+\.[a-z_]+$'),
  value      jsonb not null,
  decision   text not null default 'proposed' check (decision in ('proposed', 'decided')),
  decided_by uuid references users (id),
  decided_at timestamptz,
  revision   int not null default 1 check (revision > 0),
  updated_at timestamptz not null default now(),
  check ((decision = 'decided') = (decided_at is not null))
);
create trigger ops_settings_updated before update on ops_settings for each row execute function ng_set_updated_at();

-- Detak proses worker dan putaran terakhir tugas berkala (alerts, retention). Worker yang mati tidak bisa melapor sendiri,
-- jadi pemeriksa membaca umur detaknya.
create table ops_heartbeats (
  worker  text primary key check (worker in ('worker', 'crm', 'woowa', 'alerts', 'retention')),
  beat_at timestamptz not null default now(),
  info    jsonb not null default '{}'::jsonb
);

-- Status alarm terkini per kunci (satu baris per masalah). Dasar deduplikasi dan jeda ulang.
create table alert_state (
  alert_key        text primary key check (alert_key ~ '^[a-z]+:[a-z0-9_. -]{1,80}$'),
  area             text not null check (area in ('scalev', 'meta', 'crm', 'woowa', 'umum')),
  severity         text not null check (severity in ('warning', 'critical')),
  title            text not null check (length(title) between 1 and 160),
  detail           text not null check (length(detail) <= 500),
  state            text not null check (state in ('firing', 'resolved')),
  first_seen_at    timestamptz not null,
  last_seen_at     timestamptz not null,
  last_notified_at timestamptz,
  notify_count     int not null default 0 check (notify_count >= 0),
  resolved_at      timestamptz,
  updated_at       timestamptz not null default now(),
  check ((state = 'resolved') = (resolved_at is not null))
);
create index alert_state_firing on alert_state (severity, last_seen_at desc) where state = 'firing';
create trigger alert_state_updated before update on alert_state for each row execute function ng_set_updated_at();

-- Riwayat alarm yang dikirim, diulang, pulih atau ditekan. `delivery`: recorded = hanya dicatat (kanal perekam, tidak ada
-- yang dikirim ke luar), sent = dikirim ke kanal nyata, failed = kanal gagal, suppressed = ditekan (pantulan cepat).
create table alert_events (
  id        bigint generated always as identity primary key,
  alert_key text not null,
  kind      text not null check (kind in ('fire', 'repeat', 'resolve')),
  area      text not null check (area in ('scalev', 'meta', 'crm', 'woowa', 'umum')),
  severity  text not null check (severity in ('warning', 'critical')),
  title     text not null check (length(title) between 1 and 160),
  detail    text not null check (length(detail) <= 500),
  channel   text not null check (channel in ('recorder', 'email', 'telegram')),
  delivery  text not null check (delivery in ('recorded', 'sent', 'failed', 'suppressed')),
  error     text check (error is null or length(error) <= 300),
  at        timestamptz not null default now()
);
create index alert_events_at on alert_events (at desc, id desc);
create index alert_events_key on alert_events (alert_key, at desc);
