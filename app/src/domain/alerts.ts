// Alarm aktif ke pemilik (PRD 18, Fase A2). Domain murni: konfigurasi, usulan nilai, pemetaan hasil pemeriksaan menjadi
// kandidat alarm, dan perencana deduplikasi/jeda ulang/pulih. Tanpa I/O; waktu selalu dari pemanggil.
import { z } from "zod";

export const ALERT_AREAS = ["scalev", "meta", "crm", "woowa", "umum"] as const;
export type AlertArea = (typeof ALERT_AREAS)[number];
export type AlertSeverity = "warning" | "critical";
export const ALERT_CHANNELS = ["recorder", "email", "telegram"] as const;
export type AlertChannelKind = (typeof ALERT_CHANNELS)[number];

export const SEVERITY_LABEL: Record<AlertSeverity, string> = { warning: "Peringatan", critical: "Kritis" };
export const AREA_LABEL: Record<AlertArea, string> = { scalev: "Scalev", meta: "Meta", crm: "CRM", woowa: "WooWa", umum: "Umum" };
export const CHANNEL_LABEL: Record<AlertChannelKind, string> = { recorder: "Perekam (riwayat saja)", email: "Email", telegram: "Telegram bot" };

/** Label yang dipasang di konfigurasi, UI dan catatan selama pemilik belum memutuskan (B4, B5). */
export const AWAITING_OWNER = "menunggu keputusan pemilik";

/** Referensi rahasia: nilai (alamat, token) hanya ada di server. Bentuk sama dengan src/server/secrets.ts. */
const SECRET_REF = /^(env:[A-Z][A-Z0-9_]{2,63}|local:[a-z0-9][a-z0-9._-]{0,63})$/;
const secretRef = z.string().regex(SECRET_REF, "Gunakan referensi rahasia env:NAMA atau local:nama, bukan nilainya.");

export const alertConfigSchema = z
  .object({
    channel: z.enum(ALERT_CHANNELS),
    /** Tujuan (alamat email atau chat id) sebagai referensi rahasia. */
    recipient_ref: secretRef.nullable(),
    /** Token bot (Telegram) sebagai referensi rahasia. */
    token_ref: secretRef.nullable(),
    /** Tingkat terendah yang dikirim ke kanal. Yang lebih rendah tetap tampil di Pengaturan. */
    min_severity: z.enum(["warning", "critical"]),
    /** Alarm yang sama tidak dikirim ulang sebelum jeda ini lewat. */
    repeat_minutes: z.number().int().min(15).max(1440),
    /** Alarm yang pulih lalu muncul lagi dalam jeda ini dicatat tetapi tidak dikirim (cegah pantulan). 0 = mati. */
    flap_minutes: z.number().int().min(0).max(240),
    send_recovery: z.boolean(),
    /** Selang evaluasi oleh worker. */
    eval_every_minutes: z.number().int().min(1).max(60),
    /** Backup terakhir lebih tua dari ini = alarm (PRD 18: kehilangan data maksimal 24 jam). */
    backup_max_age_hours: z.number().int().min(1).max(168),
    /** Detak worker lebih tua dari ini = worker dianggap mati. */
    heartbeat_stale_minutes: z.number().int().min(1).max(60),
  })
  .strict()
  .superRefine((c, ctx) => {
    if (c.channel !== "recorder" && !c.recipient_ref) ctx.addIssue({ code: "custom", path: ["recipient_ref"], message: "Kanal email dan Telegram butuh penerima (referensi rahasia)." });
    if (c.channel === "telegram" && !c.token_ref) ctx.addIssue({ code: "custom", path: ["token_ref"], message: "Telegram butuh token bot (referensi rahasia)." });
    if (c.channel === "recorder" && (c.recipient_ref || c.token_ref)) ctx.addIssue({ code: "custom", path: ["channel"], message: "Kanal perekam tidak memakai penerima atau token." });
  });
export type AlertConfig = z.infer<typeof alertConfigSchema>;

/**
 * Kanal perekam = keputusan pemilik (ralat B5.1: tanpa kanal luar); alarm masuk riwayat di Pengaturan dan pita aplikasi.
 * Angka lain masih usulan agen dari PRD 18, bukan keputusan.
 */
export const PROPOSED_ALERT_CONFIG: AlertConfig = {
  channel: "recorder",
  recipient_ref: null,
  token_ref: null,
  min_severity: "critical",
  repeat_minutes: 360,
  flap_minutes: 15,
  send_recovery: true,
  eval_every_minutes: 5,
  backup_max_age_hours: 26,
  heartbeat_stale_minutes: 3,
};

export type Decision = "proposed" | "decided";

// ---------------------------------------------------------------------------------------------
// Kandidat alarm dari hasil pemeriksaan (ops:check)
// ---------------------------------------------------------------------------------------------

export interface OpsCheckLike {
  area: AlertArea;
  name: string;
  level: "ok" | "peringatan" | "alarm";
  detail: string;
}

export interface AlertCandidate {
  key: string;
  area: AlertArea;
  severity: AlertSeverity;
  title: string;
  detail: string;
}

const TITLES: [RegExp, string][] = [
  [/^db\.migrations_pending$/, "Migrasi database tertunda"],
  [/^jobs\.inbox$/, "Antrean inbox Scalev"],
  [/^jobs\.outbox$/, "Antrean outbox dan pengiriman"],
  [/^jobs\.reconcile$/, "Antrean rekonsiliasi Scalev"],
  [/^inbox\.scalev$/, "Webhook Scalev belum diterapkan"],
  [/^inbox\.woowa$/, "Webhook WooWa belum diterapkan"],
  [/^inbox\.meta$/, "Event Meta belum diterapkan"],
  [/^koneksi\.scalev$/, "Koneksi Scalev"],
  [/^rekonsiliasi\./, "Rekonsiliasi order harian menemukan selisih atau gagal"],
  [/^koneksi\.meta$/, "Koneksi Meta"],
  [/^koneksi\.woowa$/, "Koneksi WooWa"],
  [/^ad_accounts\./, "Meta terlambat atau akses gagal"],
  [/^sync_runs/, "Sinkron Meta gagal atau parsial"],
  [/^flow_tokens$/, "Timer alur CRM macet"],
  [/^messages\.sending$/, "Pesan WooWa macet saat dikirim"],
  [/^messages\.unknown$/, "Pesan WooWa status tidak diketahui"],
  [/^messages\.queued$/, "Pesan WooWa menunggu"],
  [/^henti darurat$/, "Henti darurat WooWa aktif"],
  [/^worker\./, "Worker tidak berdetak"],
  [/^backup$/, "Backup terakhir"],
];

const keyOf = (area: string, name: string): string => `${area}:${name.toLowerCase().replace(/[^a-z0-9_. -]/g, "_").slice(0, 80)}`;

/** Hasil pemeriksaan bukan-ok menjadi kandidat. Sumber simulasi yang hanya "menunggu validasi" bukan alarm (bukan sumber nyata). */
export function toCandidates(items: readonly OpsCheckLike[]): AlertCandidate[] {
  const out = new Map<string, AlertCandidate>();
  for (const i of items) {
    if (i.level === "ok") continue;
    if (i.level === "peringatan" && /\(simulasi/.test(i.detail)) continue;
    // Henti darurat memang tindakan sengaja, tetapi pengiriman tertutup: pemilik harus tahu (permintaan A2).
    const severity: AlertSeverity = i.level === "alarm" || i.name === "henti darurat" ? "critical" : "warning";
    const key = keyOf(i.area, i.name);
    const title = TITLES.find(([re]) => re.test(i.name))?.[1] ?? i.name;
    const prev = out.get(key);
    if (!prev || rank(severity) > rank(prev.severity)) out.set(key, { key, area: i.area, severity, title, detail: i.detail.slice(0, 500) });
  }
  return [...out.values()].sort((a, b) => a.key.localeCompare(b.key));
}

// ---------------------------------------------------------------------------------------------
// Perencana: deduplikasi, jeda ulang, pulih, pantulan
// ---------------------------------------------------------------------------------------------

export interface AlertStateRow {
  key: string;
  area: AlertArea;
  severity: AlertSeverity;
  title: string;
  detail: string;
  state: "firing" | "resolved";
  firstSeenAt: Date;
  lastSeenAt: Date;
  lastNotifiedAt: Date | null;
  notifyCount: number;
  resolvedAt: Date | null;
}

export interface AlertAction {
  kind: "fire" | "repeat" | "resolve";
  /** true = dicatat di riwayat tetapi tidak dikirim (pantulan cepat atau pemulihan dimatikan). */
  suppressed: boolean;
  key: string;
  area: AlertArea;
  severity: AlertSeverity;
  title: string;
  detail: string;
}

const rank = (s: AlertSeverity): number => (s === "critical" ? 2 : 1);
const MIN = 60_000;
const RETRY_FAILED_MINUTES = 15;

/**
 * Satu putaran evaluasi. `candidates` = masalah yang ada sekarang, `states` = status tersimpan. Hasil: aksi untuk kanal
 * dan baris status yang harus ditulis. Aturan:
 *  - masalah baru: kirim sekali (fire), lalu diam sampai `repeat_minutes` (repeat);
 *  - naik dari peringatan ke kritis: kirim lagi (fire);
 *  - masalah hilang: kirim pulih (resolve) bila `send_recovery`;
 *  - muncul lagi dalam `flap_minutes` setelah pulih: dicatat, tidak dikirim (suppressed);
 *  - di bawah `min_severity`: tidak dianggap alarm sama sekali (tetap terlihat lewat ops:check).
 */
export function planAlerts(candidates: readonly AlertCandidate[], states: readonly AlertStateRow[], now: Date, cfg: AlertConfig): { actions: AlertAction[]; rows: AlertStateRow[] } {
  const byKey = new Map(states.map((s) => [s.key, s]));
  const live = new Map<string, AlertCandidate>();
  for (const c of candidates) if (rank(c.severity) >= rank(cfg.min_severity)) live.set(c.key, c);
  const actions: AlertAction[] = [];
  const rows: AlertStateRow[] = [];
  const act = (kind: AlertAction["kind"], suppressed: boolean, c: AlertCandidate) => actions.push({ kind, suppressed, key: c.key, area: c.area, severity: c.severity, title: c.title, detail: c.detail });

  for (const c of [...live.values()].sort((a, b) => a.key.localeCompare(b.key))) {
    const st = byKey.get(c.key);
    const base = { key: c.key, area: c.area, severity: c.severity, title: c.title, detail: c.detail };
    if (!st) {
      act("fire", false, c);
      rows.push({ ...base, state: "firing", firstSeenAt: now, lastSeenAt: now, lastNotifiedAt: now, notifyCount: 1, resolvedAt: null });
    } else if (st.state === "resolved") {
      const flapping = cfg.flap_minutes > 0 && st.resolvedAt !== null && now.getTime() - st.resolvedAt.getTime() < cfg.flap_minutes * MIN;
      act("fire", flapping, c);
      rows.push({ ...base, state: "firing", firstSeenAt: flapping ? st.firstSeenAt : now, lastSeenAt: now, lastNotifiedAt: flapping ? st.lastNotifiedAt : now, notifyCount: flapping ? st.notifyCount : 1, resolvedAt: null });
    } else {
      const since = (st.lastNotifiedAt ?? st.firstSeenAt).getTime();
      // notifyCount 0 = percobaan terakhir gagal kirim: coba lagi lebih cepat daripada jeda ulang.
      const waitMin = st.notifyCount === 0 ? Math.min(RETRY_FAILED_MINUTES, cfg.repeat_minutes) : cfg.repeat_minutes;
      if (rank(c.severity) > rank(st.severity)) {
        act("fire", false, c);
        rows.push({ ...base, state: "firing", firstSeenAt: st.firstSeenAt, lastSeenAt: now, lastNotifiedAt: now, notifyCount: st.notifyCount + 1, resolvedAt: null });
      } else if (now.getTime() - since >= waitMin * MIN) {
        act("repeat", false, c);
        rows.push({ ...base, state: "firing", firstSeenAt: st.firstSeenAt, lastSeenAt: now, lastNotifiedAt: now, notifyCount: st.notifyCount + 1, resolvedAt: null });
      } else {
        rows.push({ ...base, state: "firing", firstSeenAt: st.firstSeenAt, lastSeenAt: now, lastNotifiedAt: st.lastNotifiedAt, notifyCount: st.notifyCount, resolvedAt: null });
      }
    }
  }
  for (const st of states) {
    if (st.state !== "firing" || live.has(st.key)) continue;
    act("resolve", !cfg.send_recovery, { key: st.key, area: st.area, severity: st.severity, title: st.title, detail: st.detail });
    rows.push({ ...st, state: "resolved", lastSeenAt: st.lastSeenAt, resolvedAt: now, lastNotifiedAt: cfg.send_recovery ? now : st.lastNotifiedAt });
  }
  return { actions, rows };
}

/** Teks pesan kanal. Hanya hitungan, umur dan nama area: tanpa nama, nomor atau isi pesan pelanggan. */
export function alertText(a: Pick<AlertAction, "kind" | "severity" | "area" | "title" | "detail">): { subject: string; body: string } {
  const tag = a.kind === "resolve" ? "PULIH" : a.severity === "critical" ? "KRITIS" : "PERINGATAN";
  const rep = a.kind === "repeat" ? " (diulang)" : "";
  return { subject: `[NgajiGaes ${tag}] ${AREA_LABEL[a.area]}: ${a.title}${rep}`, body: a.detail };
}
