"use client";

import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { PageHeader } from "@/components/PageHeader";
import { Button, EmptyState, Notice, Pager, Panel, Skeleton, StatusBadge, Tabs, pageWindow } from "@/components/ui";
import { fmtDateTime } from "@/domain/format";
import { STEP_KIND_LABEL } from "@/domain/pipeline/types";
import { useApi } from "@/features/api";
import styles from "@/features/crm/crm.module.css";
import { PIPELINE_STATUS_LABEL, pipelineTone, STATE_LABEL, stageLabel, stateTone } from "@/features/crm/labels";
import { FlowCanvas } from "@/features/pipeline/FlowCanvas";
import { PipelineControls } from "@/features/pipeline/PipelineControls";
import { LoadError } from "@/features/ui";
import type { MonitorResponse } from "@/types/crm";

const LIMIT = 10;

export function MonitorView({ id, canActivate, canEdit }: { id: string; canActivate: boolean; canEdit: boolean }) {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const version = sp.get("version");
  const step = sp.get("step");
  const view = sp.get("view") === "list" ? "list" : "canvas";
  const page = Math.max(1, Number.parseInt(sp.get("page") ?? "1", 10) || 1);
  const [zoom] = useState(1);

  const q = new URLSearchParams({ limit: String(LIMIT), cursor: String((page - 1) * LIMIT) });
  if (version) q.set("version", version);
  if (step) q.set("step", step);
  const { data, error, loading, reload } = useApi<MonitorResponse>(`/api/v1/pipelines/${id}/monitor?${q}`, { revalidateOn: ["pipeline", "contact", "order", "payment"] });

  const href = (over: Record<string, string | null>) => {
    const next = new URLSearchParams(sp.toString());
    for (const [k, v] of Object.entries(over)) {
      if (v === null) next.delete(k);
      else next.set(k, v);
    }
    return `${pathname}${next.size ? `?${next}` : ""}`;
  };

  if (error) return <><Back /><LoadError error={error} onRetry={reload} what="pemantauan alur ini" /></>;
  if (loading || !data) {
    return (
      <>
        <Back />
        <Panel pad aria-label="Memuat pemantauan"><Skeleton width="45%" height={22} /></Panel>
      </>
    );
  }

  const badges: Record<string, React.ReactNode> = {};
  const edgeCounts: Record<string, number> = {};
  for (const e of data.edges) edgeCounts[`${e.from}:${e.port}`] = e.count;
  for (const [k, s] of Object.entries(data.steps)) {
    const active = s.running + s.waiting + s.held;
    const end = s.done + s.cancelled;
    if (active + end > 0) {
      badges[k] = (
        <>
          {active > 0 ? <StatusBadge tone="amber" title="Peserta aktif di blok ini">{active} aktif</StatusBadge> : null}
          {end > 0 ? <StatusBadge tone="gray" title="Peserta yang berakhir di blok ini">{end} berakhir</StatusBadge> : null}
        </>
      );
    }
  }
  const total = step ? (data.steps[step] ? data.steps[step].running + data.steps[step].waiting + data.steps[step].held + data.steps[step].done + data.steps[step].cancelled : 0) : 0;
  const win = pageWindow(page - 1, LIMIT, total);
  const old = data.versions.filter((v) => v.status === "superseded");
  const stepLabel = (k: string) => data.definition.steps.find((s) => s.step_key === k)?.label ?? k;
  const sum = data.versions.find((v) => v.version === data.version.version);

  return (
    <>
      <Back />
      <PageHeader
        title={`Pantau: ${data.pipeline.name}`}
        sub={`Versi ${data.version.version} (${data.version.status === "active" ? "aktif" : data.version.status === "superseded" ? "lama" : data.version.status})`}
        actions={
          <>
            <label className={styles.row} style={{ gap: 8 }}>
              <span className={styles.mini}>Versi</span>
              <select className={styles.sel} aria-label="Pilih versi" value={String(data.version.version)} onChange={(e) => router.replace(href({ version: e.target.value, step: null, page: null }))}>
                {data.versions.map((v) => (
                  <option key={v.id} value={v.version}>
                    v{v.version} · {v.status === "active" ? "aktif" : v.status === "draft" ? "draf" : "lama"}
                  </option>
                ))}
              </select>
            </label>
            {canEdit ? <Button href={`/pipeline/${id}/editor`}>Buka editor</Button> : null}
          </>
        }
      />
      <div className={styles.row} style={{ marginBottom: 12 }}>
        <StatusBadge tone={pipelineTone(data.pipeline.status)}>{PIPELINE_STATUS_LABEL[data.pipeline.status]}</StatusBadge>
        {canActivate ? <PipelineControls pipeline={{ id, status: data.pipeline.status }} versions={data.versions} onChanged={reload} /> : null}
      </div>
      {data.pipeline.status === "paused" ? (
        <div style={{ marginBottom: 12 }}>
          <Notice tone="amber" live>
            Alur dijeda{data.pipeline.paused_at ? ` sejak ${fmtDateTime(data.pipeline.paused_at)}` : ""}
            {data.pipeline.pause_reason ? `: ${data.pipeline.pause_reason}` : ""}. Pembayaran dan pencabutan izin tetap diproses.
          </Notice>
        </div>
      ) : null}
      {old.length > 0 && data.version.status === "active" ? (
        <div style={{ marginBottom: 12 }}>
          <Notice>
            Peserta yang sudah berjalan tetap mengikuti versi asalnya ({old.map((v) => `v${v.version}: ${v.participants.running} berjalan`).join(", ")}). Pilih versi lain untuk melihat jadwal lamanya.
          </Notice>
        </div>
      ) : null}

      <div className={styles.toolbar}>
        <Tabs
          label="Tampilan"
          value={view}
          items={[
            { value: "canvas", label: "Kanvas", href: href({ view: null }) },
            { value: "list", label: "Daftar", href: href({ view: "list" }) },
          ]}
        />
        {sum ? (
          <small>
            Versi ini: {sum.participants.running} berjalan · {sum.participants.done} selesai · {sum.participants.cancelled} dibatalkan
          </small>
        ) : null}
      </div>

      {view === "canvas" ? (
        <Panel aria-label="Diagram alur">
          <FlowCanvas
            def={data.definition}
            zoom={zoom}
            selected={step}
            readOnly
            badges={badges}
            edgeCounts={edgeCounts}
            label={`Diagram versi ${data.version.version}. Pilih blok untuk melihat peserta.`}
            onSelect={(k) => router.replace(href({ step: k, page: null }), { scroll: false })}
          />
        </Panel>
      ) : (
        <Panel aria-label="Daftar blok">
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <caption style={{ position: "absolute", left: -9999 }}>Peserta per blok</caption>
            <thead>
              <tr>
                {["Blok", "Berjalan", "Menunggu", "Ditahan", "Selesai", "Dibatalkan"].map((h) => (
                  <th key={h} scope="col" style={{ textAlign: "left", padding: "10px 16px", fontSize: 12, color: "var(--muted)" }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.definition.steps.map((s) => {
                const c = data.steps[s.step_key]!;
                return (
                  <tr key={s.step_key} style={{ borderTop: "1px solid #edf0ee" }}>
                    <td style={{ padding: "10px 16px" }}>
                      <Link href={href({ step: s.step_key, page: null })}>{s.label}</Link> <small>{STEP_KIND_LABEL[s.kind]}</small>
                    </td>
                    {[c.running, c.waiting, c.held, c.done, c.cancelled].map((n, i) => (
                      <td key={i} style={{ padding: "10px 16px" }}>{n}</td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Panel>
      )}
      <p className={styles.mini} style={{ margin: "8px 2px" }}>{data.denominators.step_counts}. Garis: {data.denominators.edge_counts}.</p>

      <div className={styles.cols} style={{ marginTop: "var(--gap)" }}>
        <Panel title={step ? `Peserta di “${stepLabel(step)}”` : "Peserta"} pad aria-label="Peserta">
          {!step ? (
            <EmptyState message="Pilih blok pada diagram untuk melihat peserta dan alasan mereka menunggu atau berhenti." />
          ) : data.participants.length === 0 ? (
            <EmptyState message="Belum ada peserta di blok ini pada versi ini." />
          ) : (
            <>
              <ul className={styles.list}>
                {data.participants.map((p) => (
                  <li key={p.token_id}>
                    <div style={{ minWidth: 0 }}>
                      <b>{p.name ? <Link href={`/kontak/${p.contact_id}`}>{p.name}</Link> : "Identitas disembunyikan"}</b>
                      <small>Tahap peluang: {stageLabel(p.deal_stage)} · masuk {fmtDateTime(p.entered_at)}</small>
                      <small>{p.reason}{p.resume_at && (p.state === "waiting" || p.state === "held") ? ` Jadwal berikutnya ${fmtDateTime(p.resume_at)}.` : ""}</small>
                    </div>
                    <StatusBadge tone={stateTone(p.state)}>{STATE_LABEL[p.state] ?? p.state}</StatusBadge>
                  </li>
                ))}
              </ul>
              <Pager from={win.from} to={win.to} total={total} hasPrev={page > 1} hasNext={data.next_cursor !== null} prevHref={href({ page: page - 1 > 1 ? String(page - 1) : null })} nextHref={href({ page: String(page + 1) })} />
            </>
          )}
        </Panel>
        <div className={styles.col}>
          <Panel title="Hasil peserta" pad>
            {data.outcomes.length === 0 ? (
              <EmptyState message="Belum ada peserta yang berakhir." />
            ) : (
              <ul className={styles.list}>
                {data.outcomes.map((o) => (
                  <li key={`${o.state}:${o.outcome}`}>
                    <div>
                      <b>{STATE_LABEL[o.state] ?? o.state}</b>
                      <small>{o.reason}</small>
                    </div>
                    <b>{o.count}</b>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
          <Panel title="Versi" pad>
            <ul className={styles.list}>
              {data.versions.map((v) => (
                <li key={v.id}>
                  <div>
                    <b>
                      <Link href={href({ version: String(v.version), step: null, page: null })}>Versi {v.version}</Link>
                    </b>
                    <small>
                      {v.status === "active" ? "Aktif" : v.status === "draft" ? "Draf" : "Lama"}
                      {v.published_at ? ` · diaktifkan ${fmtDateTime(v.published_at)}` : ""}
                    </small>
                  </div>
                  <small>{v.participants.running} berjalan · {v.participants.done} selesai · {v.participants.cancelled} batal</small>
                </li>
              ))}
            </ul>
          </Panel>
        </div>
      </div>
    </>
  );
}

function Back() {
  return (
    <p style={{ marginBottom: 14 }}>
      <Link href="/pipeline" style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
        <ArrowLeft size={15} aria-hidden="true" /> Kembali ke daftar alur
      </Link>
    </p>
  );
}
