// Tipe API operasi: alarm dan retensi data pribadi (Fase A2, A3). Dipisah dari api.ts agar tidak bentrok dengan pekerjaan lain.
import type { AlertArea, AlertChannelKind, AlertConfig, AlertSeverity, Decision } from "@/domain/alerts";

export interface AlertStateDto {
  key: string;
  area: AlertArea;
  severity: AlertSeverity;
  title: string;
  detail: string;
  first_seen_at: string;
  last_seen_at: string;
  last_notified_at: string | null;
  notify_count: number;
}

export interface AlertEventDto {
  id: string;
  at: string;
  key: string;
  kind: "fire" | "repeat" | "resolve";
  area: AlertArea;
  severity: AlertSeverity;
  title: string;
  detail: string;
  channel: AlertChannelKind;
  delivery: "recorded" | "sent" | "failed" | "suppressed";
  error: string | null;
}

export interface AlertsResponse {
  as_of: string;
  simulation: boolean;
  config: AlertConfig;
  decision: Decision;
  decided_at: string | null;
  revision: number;
  /** Nilai usulan agen (menunggu keputusan pemilik bila decision = proposed). */
  proposed: AlertConfig;
  channel: { name: AlertChannelKind; external: boolean; ready: boolean; note: string };
  active: AlertStateDto[];
  history: AlertEventDto[];
  last_evaluated_at: string | null;
  evaluator: "worker" | "demo";
}

export interface RetentionItemDto {
  kind: string;
  label: string;
  what: string;
  action: "hapus" | "samarkan";
  days: number;
  proposed_days: number;
  /** Batas bawah yang diizinkan server (mis. event live tidak kurang dari 7 hari agar SSE tidak putus). */
  min_days: number;
  last_run_at: string | null;
  last_run_count: number | null;
}

export interface RetentionResponse {
  as_of: string;
  simulation: boolean;
  decision: Decision;
  decided_at: string | null;
  revision: number;
  items: RetentionItemDto[];
  /** Jumlah baris yang akan terkena bila dijalankan sekarang (dry-run), per jenis. */
  preview: Record<string, number> | null;
  runner: "worker" | "demo";
}

export interface DataRequestDto {
  id: string;
  at: string;
  kind: "erase" | "correct";
  contact_id: string;
  by: string | null;
  reason: string;
  summary: Record<string, number | string>;
}

export interface DataRequestResult {
  ok: true;
  kind: "erase" | "correct";
  contact_id: string;
  /** true bila kontak sudah dihapus sebelumnya (permintaan diulang tidak mengubah apa pun). */
  already: boolean;
  summary: Record<string, number | string>;
}
export interface DataRequestsResponse {
  items: DataRequestDto[];
}
