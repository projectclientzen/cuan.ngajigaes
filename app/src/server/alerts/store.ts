// Penyimpanan status dan riwayat alarm: PostgreSQL (test/live) dan memori (demo). Satu putaran ditulis atomik.
import type { AlertArea, AlertChannelKind, AlertSeverity, AlertStateRow } from "@/domain/alerts";
import { rows as qrows, type Queryable } from "@/server/db/tx";

export interface NewAlertEvent {
  key: string;
  kind: "fire" | "repeat" | "resolve";
  area: AlertArea;
  severity: AlertSeverity;
  title: string;
  detail: string;
  channel: AlertChannelKind;
  delivery: "recorded" | "sent" | "failed" | "suppressed";
  error: string | null;
  at: Date;
}
export interface AlertEventRow extends NewAlertEvent {
  id: string;
}

export interface AlertStore {
  loadStates(): Promise<AlertStateRow[]>;
  apply(rows: AlertStateRow[], events: NewAlertEvent[]): Promise<void>;
  recent(limit: number): Promise<AlertEventRow[]>;
}

type StateDb = {
  alert_key: string; area: AlertArea; severity: AlertSeverity; title: string; detail: string; state: "firing" | "resolved";
  first_seen_at: Date; last_seen_at: Date; last_notified_at: Date | null; notify_count: number; resolved_at: Date | null;
};
const toRow = (r: StateDb): AlertStateRow => ({
  key: r.alert_key, area: r.area, severity: r.severity, title: r.title, detail: r.detail, state: r.state, firstSeenAt: r.first_seen_at, lastSeenAt: r.last_seen_at,
  lastNotifiedAt: r.last_notified_at, notifyCount: r.notify_count, resolvedAt: r.resolved_at,
});

export function pgAlertStore(q: Queryable): AlertStore {
  return {
    async loadStates() {
      return (await qrows<StateDb>(q, "select * from alert_state")).map(toRow);
    },
    async apply(rows, events) {
      for (const r of rows) {
        await q.query(
          `insert into alert_state (alert_key, area, severity, title, detail, state, first_seen_at, last_seen_at, last_notified_at, notify_count, resolved_at)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
           on conflict (alert_key) do update set area = excluded.area, severity = excluded.severity, title = excluded.title, detail = excluded.detail, state = excluded.state,
             first_seen_at = excluded.first_seen_at, last_seen_at = excluded.last_seen_at, last_notified_at = excluded.last_notified_at, notify_count = excluded.notify_count, resolved_at = excluded.resolved_at`,
          [r.key, r.area, r.severity, r.title, r.detail.slice(0, 500), r.state, r.firstSeenAt, r.lastSeenAt, r.lastNotifiedAt, r.notifyCount, r.resolvedAt],
        );
      }
      for (const e of events) {
        await q.query(
          "insert into alert_events (alert_key, kind, area, severity, title, detail, channel, delivery, error, at) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)",
          [e.key, e.kind, e.area, e.severity, e.title, e.detail.slice(0, 500), e.channel, e.delivery, e.error, e.at],
        );
      }
    },
    async recent(limit) {
      const r = await qrows<{ id: string; alert_key: string; kind: NewAlertEvent["kind"]; area: AlertArea; severity: AlertSeverity; title: string; detail: string; channel: AlertChannelKind; delivery: NewAlertEvent["delivery"]; error: string | null; at: Date }>(
        q, "select id::text, alert_key, kind, area, severity, title, detail, channel, delivery, error, at from alert_events order by at desc, id desc limit $1", [limit],
      );
      return r.map((x) => ({ id: x.id, key: x.alert_key, kind: x.kind, area: x.area, severity: x.severity, title: x.title, detail: x.detail, channel: x.channel, delivery: x.delivery, error: x.error, at: x.at }));
    },
  };
}

interface Mem { states: Map<string, AlertStateRow>; events: AlertEventRow[]; seq: number }
const g = globalThis as { __ngAlertMem?: Mem };
const mem = (): Mem => (g.__ngAlertMem ??= { states: new Map(), events: [], seq: 0 });
export const resetMemoryAlerts = (): void => {
  g.__ngAlertMem = undefined;
};

export function memoryAlertStore(): AlertStore {
  return {
    async loadStates() {
      return [...mem().states.values()].map((s) => ({ ...s }));
    },
    async apply(rows, events) {
      const m = mem();
      for (const r of rows) m.states.set(r.key, { ...r });
      for (const e of events) m.events.push({ ...e, id: String(++m.seq) });
      if (m.events.length > 500) m.events.splice(0, m.events.length - 500);
    },
    async recent(limit) {
      return [...mem().events].reverse().slice(0, limit);
    },
  };
}
