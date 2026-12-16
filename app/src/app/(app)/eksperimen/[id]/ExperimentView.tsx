"use client";

import { Pencil } from "lucide-react";
import { useState } from "react";
import { PageHeader } from "@/components/PageHeader";
import { Button, DataTable, Dialog, Notice, Panel, PanelSkeleton, Row, StatusBadge, Tiles, useToast, type Column } from "@/components/ui";
import { fmtDate, fmtDateTime, mult, num, rp } from "@/domain/format";
import { EXPERIMENT_KIND_LABEL, EXPERIMENT_STATUS_LABEL, VERDICT_LABEL, VERDICTS } from "@/domain/produk";
import type { ExperimentAction, ExperimentDetailResponse, ExperimentMaterial, ExperimentStatus, ExperimentVerdict } from "@/types/produk";
import { ApiRequestError, apiFetch, useApi as useApiBase } from "@/features/api";
import { BackLink } from "@/features/BackLink";
import { MetricValue, metricText } from "@/features/produk/metric";
import shared from "@/features/shared.module.css";
import { LoadError, MetaBanner } from "@/features/ui";
import { ExperimentFormDialog } from "../ExperimentFormDialog";
import styles from "../eksperimen.module.css";

const TONE: Record<ExperimentStatus, "green" | "amber" | "blue" | "gray" | "red"> = { draft: "gray", running: "green", paused: "amber", concluded: "blue", cancelled: "gray" };
const ACTION_LABEL: Record<ExperimentAction, string> = { start: "Mulai", pause: "Jeda", resume: "Lanjutkan", conclude: "Simpulkan", cancel: "Batalkan" };

const columns: Column<ExperimentMaterial>[] = [
  {
    key: "m",
    header: "Materi",
    width: "1.6fr",
    cell: (m) => (
      <span className={styles.matName}>
        <b>{m.label}</b>
        <small>{m.arm === "control" ? "Pembanding" : "Varian"}{m.ad_id ? ` · ${m.ad_id}` : " · belum dikaitkan ke iklan"}</small>
      </span>
    ),
  },
  { key: "s", header: "Belanja", width: "1fr", cell: (m) => <MetricValue m={m.spend} /> },
  { key: "o", header: "Order lunas", width: ".8fr", cell: (m) => (m.paid_orders === null ? "—" : num(m.paid_orders)) },
];

export function ExperimentView({ id }: { id: string }) {
  const { data, error, reload } = useApi(id);
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [concluding, setConcluding] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [busy, setBusy] = useState<ExperimentAction | null>(null);
  const e = data?.experiment;

  async function run(action: ExperimentAction, extra: Record<string, unknown> = {}) {
    if (!e) return;
    setBusy(action);
    try {
      await apiFetch<ExperimentDetailResponse>(`/api/v1/experiments/${e.id}/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ revision: e.revision, ...extra }),
      });
      toast.show(`${ACTION_LABEL[action]} berhasil.`);
      reload();
    } catch (err) {
      toast.show(err instanceof ApiRequestError && err.kind === "conflict" ? `${err.message}` : err instanceof Error ? err.message : "Gagal. Coba lagi.");
      reload();
    } finally {
      setBusy(null);
    }
  }

  const r = data?.results;
  const loss = r ? metricText(r.loss) : null;

  return (
    <>
      <MetaBanner meta={data?.sources.meta} />
      <BackLink href="/produk" label="Produk & tes" />
      <PageHeader
        title={e?.title ?? `Eksperimen ${id}`}
        sub={e ? `${e.id} · ${e.product.name} · ${EXPERIMENT_KIND_LABEL[e.kind]}` : undefined}
        actions={
          data && e ? (
            <>
              <StatusBadge tone={TONE[e.status]}>{e.verdict ? `${EXPERIMENT_STATUS_LABEL[e.status]} · ${VERDICT_LABEL[e.verdict]}` : EXPERIMENT_STATUS_LABEL[e.status]}</StatusBadge>
              {data.can_write ? (
                <Button icon={<Pencil size={16} aria-hidden="true" />} onClick={() => setEditing(true)} disabled={e.status === "cancelled"}>
                  Ubah
                </Button>
              ) : null}
              {data.allowed_actions.map((a) => {
                const why = data.held[a];
                return (
                  <Button
                    key={a}
                    variant={a === "start" || a === "resume" ? "primary" : "secondary"}
                    tone={a === "cancel" ? "danger" : "default"}
                    disabled={Boolean(why) || busy !== null}
                    aria-describedby={why ? `why-${a}` : undefined}
                    onClick={() => (a === "conclude" ? setConcluding(true) : a === "cancel" ? setCancelling(true) : run(a))}
                  >
                    {ACTION_LABEL[a]}
                  </Button>
                );
              })}
            </>
          ) : null
        }
      />
      {error ? (
        <LoadError error={error} onRetry={reload} what="eksperimen" />
      ) : !data || !e || !r ? (
        <PanelSkeleton height={520} label="Memuat eksperimen" />
      ) : (
        <>
          {data.allowed_actions.some((a) => data.held[a]) ? (
            <div className={styles.hold}>
              {data.allowed_actions.filter((a) => data.held[a]).map((a) => (
                <Notice key={a} tone="amber">
                  <span id={`why-${a}`}>{`${ACTION_LABEL[a]} ditahan: ${data.held[a]}`}</span>
                </Notice>
              ))}
            </div>
          ) : null}
          <div style={{ height: "var(--gap)" }} />
          <Tiles
            label="Anggaran dan realisasi"
            className={styles.tiles}
            items={[
              { label: "Pagu tes", value: rp(Number(e.spend_cap)), note: e.status === "running" || e.status === "paused" ? "Dana terikat" : "Dana dicadangkan saat dimulai" },
              { label: "Realisasi belanja", value: r.spend.value === null ? null : rp(Number(r.spend.value)), note: metricText(r.spend).note ?? "Bagian dari belanja produk" },
              { label: "Rugi sementara", value: r.loss.value === null ? null : rp(Number(r.loss.value)), note: r.loss_limit_reached ? `Batas rugi ${rp(Number(e.loss_limit))} tercapai` : `Batas rugi ${rp(Number(e.loss_limit))}` },
              {
                label: "Dana tersedia",
                value: data.funds ? rp(Number(data.available_after_start ?? data.funds.available)) : null,
                note: data.available_after_start !== null ? "Jika eksperimen ini dimulai" : "Setelah komitmen tes",
              },
            ]}
          />
          {r.loss_limit_reached ? <Notice tone="red" live>Batas rugi tercapai. Tinjau lalu catat keputusan. Aplikasi tidak menghentikan iklan di Meta.</Notice> : null}
          {loss && r.loss.value === null && r.reason ? <Notice>{loss.note}</Notice> : null}
          <div style={{ height: "var(--gap)" }} />
          <div className={styles.layout}>
            <div className={styles.col}>
              <Panel title="Materi yang diuji" action={<small>{data.materials.length} materi</small>}>
                <DataTable caption="Materi yang diuji" columns={columns} rows={data.materials} getKey={(m) => m.id} />
              </Panel>
              <Panel pad title="Hasil sementara" action={<StatusBadge tone={r.state === "complete" ? "green" : r.state === "stale" ? "amber" : "gray"}>{r.state === "complete" ? "Lengkap" : r.state === "stale" ? "Sementara" : "Belum tersedia"}</StatusBadge>}>
                {r.window ? (
                  <Notice tone={data.recommendations.enabled ? "info" : "amber"}>
                    {data.recommendations.enabled
                      ? `Jendela ${fmtDate(r.window.from)} s.d. ${fmtDate(r.window.to)} (${r.days_observed} hari).`
                      : `Data Meta tertunda. Hasil bersifat sementara dan kesimpulan lolos ditahan.`}
                  </Notice>
                ) : (
                  <Notice>{metricText(r.spend).note ?? "Hasil muncul setelah eksperimen dimulai dan materi dikaitkan ke iklan."}</Notice>
                )}
                <Row label="Order lunas teratribusi" value={r.paid_orders === null ? "—" : num(r.paid_orders)} />
                <Row label="Omzet teratribusi" value={<MetricValue m={r.revenue} />} />
                <Row label="CPA" sub={e.target_cpa ? `Target ${rp(Number(e.target_cpa))}` : undefined} value={<MetricValue m={r.cpa} />} />
                <Row label="ROAS internal" value={r.roas === null ? "—" : mult(r.roas)} />
                <Row
                  label="Bukti minimum"
                  sub={`${r.evidence.orders ?? "—"} dari ${r.evidence.min_orders} order · ${r.days_observed} dari ${r.evidence.min_days} hari`}
                  value={r.evidence.met ? "Terpenuhi" : "Belum"}
                />
                {r.capacity ? <Row label="Kapasitas" sub={r.capacity.full ? "Kapasitas penuh" : undefined} value={`${r.capacity.used ?? "—"} / ${num(r.capacity.limit)}`} /> : null}
              </Panel>
            </div>
            <div className={styles.col}>
              <Panel pad title="Hipotesis dan jadwal">
                <p className={styles.hyp}>{e.hypothesis}</p>
                <Row label="Variabel yang diuji" value={e.variable} />
                <Row label="Produk" sub={`Status ${e.product.stage === "active" ? "aktif" : e.product.stage === "ready" ? "siap" : e.product.stage}`} value={e.product.name} href={`/produk/${e.product.id}`} />
                <Row label="Jadwal" value={e.starts_on ? `${fmtDate(e.starts_on)}${e.ends_on ? ` – ${fmtDate(e.ends_on)}` : ""}` : "Belum dimulai"} />
                <Row label="Tinjauan berikutnya" sub={e.review_note ?? undefined} value={e.review_on ? fmtDate(e.review_on) : "Belum dijadwalkan"} />
                <Row label="PIC" value={e.owner?.name ?? "Belum ditetapkan"} />
                <Row label="Revisi" sub={`Diubah ${fmtDateTime(e.updated_at)}`} value={String(e.revision)} />
              </Panel>
              <Panel pad title="Keputusan">
                {data.decisions.length === 0 ? (
                  <p className={styles.muted}>Belum ada keputusan. Catat lolos, iterasi, berhenti atau bukti kurang beserta alasannya saat menyimpulkan.</p>
                ) : (
                  data.decisions.map((d) => <Row key={d.id} label={VERDICT_LABEL[d.verdict]} sub={`${d.decided_by} · ${fmtDateTime(d.decided_at)} · ${d.reason}`} value={d.review_on ? `Tinjau ${fmtDate(d.review_on)}` : ""} />)
                )}
              </Panel>
            </div>
          </div>
          {data.can_write ? <ExperimentFormDialog open={editing} onClose={() => setEditing(false)} mode={{ kind: "edit", detail: data }} onSaved={reload} /> : null}
          <ConcludeDialog open={concluding} onClose={() => setConcluding(false)} held={data.held.conclude_pass} onSubmit={(b) => run("conclude", b)} />
          <CancelDialog open={cancelling} onClose={() => setCancelling(false)} onSubmit={(reason) => run("cancel", { reason })} />
        </>
      )}
    </>
  );
}

function useApi(id: string) {
  return useApiBase<ExperimentDetailResponse>(`/api/v1/experiments/${encodeURIComponent(id)}`, { revalidateOn: ["product", "order", "payment", "ad", "source"] });
}

function ConcludeDialog({ open, onClose, held, onSubmit }: { open: boolean; onClose: () => void; held?: string; onSubmit: (b: { verdict: ExperimentVerdict; reason: string; review_on: string | null }) => void }) {
  const [verdict, setVerdict] = useState<ExperimentVerdict>("iterate");
  const [reason, setReason] = useState("");
  const [reviewOn, setReviewOn] = useState("");
  const bad = reason.trim().length < 3;
  return (
    <Dialog open={open} onClose={onClose} title="Simpulkan eksperimen">
      <form
        noValidate
        onSubmit={(ev) => {
          ev.preventDefault();
          if (bad) return;
          onSubmit({ verdict, reason: reason.trim(), review_on: reviewOn || null });
          onClose();
        }}
      >
        <fieldset className={`${shared.fieldset} ${shared.field}`}>
          <legend>Keputusan</legend>
          <div className={shared.radios} style={{ gridTemplateColumns: "repeat(2,minmax(0,1fr))" }}>
            {VERDICTS.map((v) => (
              <label key={v} className={shared.radio} style={v === "pass" && held ? { opacity: 0.55 } : undefined}>
                <input type="radio" name="verdict" checked={verdict === v} disabled={v === "pass" && Boolean(held)} onChange={() => setVerdict(v)} />
                {VERDICT_LABEL[v]}
              </label>
            ))}
          </div>
          {held ? <small className={styles.why}>Lolos ditahan: {held}</small> : null}
        </fieldset>
        <label className={shared.field}>
          <span className={shared.lbl}>Alasan dan bukti</span>
          <textarea value={reason} maxLength={500} onChange={(x) => setReason(x.target.value)} aria-invalid={bad && reason.length > 0 ? true : undefined} />
          <small className={shared.hint}>Minimal 3 karakter. Keputusan hanya dicatat internal, tidak mengubah iklan di Meta.</small>
        </label>
        <label className={shared.field}>
          <span className={shared.lbl}>Tinjauan berikutnya (opsional)</span>
          <input type="date" value={reviewOn} onChange={(x) => setReviewOn(x.target.value)} />
        </label>
        <Button variant="primary" type="submit" wide disabled={bad}>
          Catat keputusan
        </Button>
      </form>
    </Dialog>
  );
}

function CancelDialog({ open, onClose, onSubmit }: { open: boolean; onClose: () => void; onSubmit: (reason: string) => void }) {
  const [reason, setReason] = useState("");
  const bad = reason.trim().length < 3;
  return (
    <Dialog open={open} onClose={onClose} title="Batalkan eksperimen">
      <form
        noValidate
        onSubmit={(ev) => {
          ev.preventDefault();
          if (bad) return;
          onSubmit(reason.trim());
          onClose();
        }}
      >
        <Notice tone="amber">Dana tes yang terikat dilepas. Eksperimen yang dibatalkan tidak bisa dibuka lagi.</Notice>
        <label className={shared.field} style={{ marginTop: 16 }}>
          <span className={shared.lbl}>Alasan pembatalan</span>
          <input type="text" value={reason} maxLength={500} onChange={(x) => setReason(x.target.value)} />
        </label>
        <Button variant="primary" tone="danger" type="submit" wide disabled={bad}>
          Batalkan eksperimen
        </Button>
      </form>
    </Dialog>
  );
}
