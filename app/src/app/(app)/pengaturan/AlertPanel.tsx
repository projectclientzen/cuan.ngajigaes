"use client";

import "@/features/zod-tanpa-jit";
import { Activity } from "lucide-react";
import { useEffect, useState } from "react";
import { Button, Notice, Panel, PanelSkeleton, Row, StatusBadge, useToast, type BadgeTone } from "@/components/ui";
import { AREA_LABEL, AWAITING_OWNER, CHANNEL_LABEL, SEVERITY_LABEL } from "@/domain/alerts";
import { fmtDateTime } from "@/domain/format";
import type { AlertEventDto, AlertsResponse } from "@/types/ops";
import { ApiRequestError, apiFetch, useApi } from "@/features/api";
import { LoadError } from "@/features/ui";

const KIND: Record<AlertEventDto["kind"], string> = { fire: "Alarm", repeat: "Diulang", resolve: "Pulih" };
const DELIVERY: Record<AlertEventDto["delivery"], { label: string; tone: BadgeTone }> = {
  recorded: { label: "Dicatat", tone: "gray" },
  sent: { label: "Terkirim", tone: "green" },
  failed: { label: "Gagal kirim", tone: "red" },
  suppressed: { label: "Ditekan", tone: "gray" },
};
const SEV_TONE: Record<"warning" | "critical", BadgeTone> = { warning: "amber", critical: "red" };

function minutesLabel(m: number): string {
  if (m % 60 === 0) return `${m / 60} jam`;
  return `${m} menit`;
}

export function AlertPanel({ canWrite }: { canWrite: boolean }) {
  const toast = useToast();
  const alerts = useApi<AlertsResponse>("/api/v1/alerts", { revalidateOn: ["source"] });
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const loaded = alerts.data !== null;
  // Tautan pita alarm (#alarm): panel baru ada setelah data tiba, jadi gulir di sini.
  useEffect(() => {
    if (loaded && window.location.hash === "#alarm") document.getElementById("alarm")?.scrollIntoView();
  }, [loaded]);

  async function evaluate() {
    setBusy(true);
    setFailure(null);
    try {
      await apiFetch("/api/v1/alerts/evaluate", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      toast.show("Alarm dievaluasi.");
      alerts.reload();
    } catch (e) {
      setFailure(e instanceof ApiRequestError ? e.message : "Gagal mengevaluasi alarm. Coba lagi.");
    } finally {
      setBusy(false);
    }
  }

  if (alerts.error) return <LoadError error={alerts.error} onRetry={alerts.reload} what="alarm" />;
  const d = alerts.data;
  if (!d) return <PanelSkeleton height={360} label="Memuat alarm" />;
  const awaiting = d.decision === "proposed";

  return (
    <div id="alarm">
      <Panel pad title="Alarm ke pemilik" data-testid="panel-alarm">
        <Row
          label="Kanal"
          sub={d.channel.note}
          value={
            <>
              <StatusBadge tone="gray">{CHANNEL_LABEL[d.config.channel]}</StatusBadge>
              {awaiting ? <StatusBadge tone="amber" title="Kanal dan penerima belum diputuskan pemilik (B5)">{`Usulan, ${AWAITING_OWNER}`}</StatusBadge> : null}
            </>
          }
        />
        <Row label="Tingkat yang dikirim" sub="Tingkat lebih rendah tetap tampil di sini" value={d.config.min_severity === "critical" ? "Kritis saja" : "Peringatan dan kritis"} />
        <Row label="Jeda ulang" sub="Alarm yang sama tidak diulang sebelum jeda ini" value={minutesLabel(d.config.repeat_minutes)} />
        <Row label="Kirim saat pulih" value={d.config.send_recovery ? "Ya" : "Tidak"} />
        <Row label="Batas umur backup" sub="Backup lebih tua dari ini dianggap alarm" value={`${d.config.backup_max_age_hours} jam`} />
        <Row
          label="Evaluasi terakhir"
          sub={d.evaluator === "demo" ? "Demo: dievaluasi saat halaman dibuka" : `Worker, tiap ${minutesLabel(d.config.eval_every_minutes)}`}
          value={d.last_evaluated_at ? `${fmtDateTime(d.last_evaluated_at)}` : "Belum pernah"}
        />

        <h3 style={{ margin: "18px 0 4px", fontSize: 14 }}>Alarm aktif</h3>
        {d.active.length === 0 ? (
          <p style={{ margin: "8px 0 0", fontSize: 14, color: "var(--muted, #5b6b64)" }} data-testid="alarm-kosong">
            Tidak ada alarm aktif.
          </p>
        ) : (
          <div data-testid="alarm-aktif">
            {d.active.map((a) => (
              <Row
                key={a.key}
                label={`${AREA_LABEL[a.area]} · ${a.title}`}
                sub={`${a.detail} · sejak ${fmtDateTime(a.first_seen_at)} · terkirim ${a.notify_count}x`}
                value={<StatusBadge tone={SEV_TONE[a.severity]}>{SEVERITY_LABEL[a.severity]}</StatusBadge>}
              />
            ))}
          </div>
        )}

        <h3 style={{ margin: "18px 0 4px", fontSize: 14 }}>Riwayat alarm</h3>
        {d.history.length === 0 ? (
          <p style={{ margin: "8px 0 0", fontSize: 14, color: "var(--muted, #5b6b64)" }}>Belum ada riwayat.</p>
        ) : (
          <div data-testid="alarm-riwayat">
            {d.history.slice(0, 8).map((h) => (
              <Row
                key={h.id}
                label={`${KIND[h.kind]} · ${AREA_LABEL[h.area]} · ${h.title}`}
                sub={`${fmtDateTime(h.at)} · ${CHANNEL_LABEL[h.channel]}${h.error ? ` · ${h.error}` : ""}`}
                value={<StatusBadge tone={DELIVERY[h.delivery].tone}>{DELIVERY[h.delivery].label}</StatusBadge>}
              />
            ))}
          </div>
        )}

        {awaiting ? <Notice tone="amber">{`Kanal alarm dan penerimanya ${AWAITING_OWNER} (B5). Nilai di atas adalah usulan; sampai diputuskan, alarm hanya tercatat di riwayat ini.`}</Notice> : null}
        {failure ? (
          <Notice tone="red" live>
            {failure}
          </Notice>
        ) : null}
        {canWrite ? (
          <Button wide disabled={busy} icon={<Activity size={17} aria-hidden="true" />} onClick={evaluate}>
            Evaluasi sekarang
          </Button>
        ) : null}
      </Panel>
    </div>
  );
}
