"use client";

import { Eye, Pencil, Plus } from "lucide-react";
import { useState } from "react";
import { PageHeader } from "@/components/PageHeader";
import { Button, EmptyState, Notice, Panel, Skeleton, StatusBadge } from "@/components/ui";
import { fmtDateTime } from "@/domain/format";
import { useApi } from "@/features/api";
import styles from "@/features/crm/crm.module.css";
import { KIND_LABEL, PIPELINE_STATUS_LABEL, pipelineTone } from "@/features/crm/labels";
import { CreatePipelineDialog } from "@/features/pipeline/CreatePipelineDialog";
import { LoadError } from "@/features/ui";
import { RealSendBadge } from "@/features/woowa/RealSendBadge";
import type { PipelineList } from "@/types/crm";
import type { LiveStatusDto } from "@/types/woowa";
import grid from "./pipeline.module.css";

export function PipelineListView({ canEdit }: { canEdit: boolean }) {
  const { data, error, loading, reload } = useApi<PipelineList>("/api/v1/pipelines", { revalidateOn: ["pipeline"] });
  const live = useApi<LiveStatusDto>("/api/v1/woowa/live").data;
  const [open, setOpen] = useState(false);
  return (
    <>
      <PageHeader
        title="Pipeline CRM"
        sub="Atur alur dan uji dengan pelanggan simulasi."
        actions={
          canEdit ? (
            <Button variant="primary" icon={<Plus size={16} aria-hidden="true" />} onClick={() => setOpen(true)}>
              Buat alur
            </Button>
          ) : undefined
        }
      />
      <div style={{ marginBottom: 14 }}>
        <Notice>Tidak ada pesan yang dikirim. Pemeriksaan izin, STOP dan status pembayaran selalu berlaku, juga saat simulasi.</Notice>
      </div>
      {error ? (
        <LoadError error={error} onRetry={reload} what="daftar alur" />
      ) : loading || !data ? (
        <Panel pad aria-label="Memuat alur"><Skeleton width="50%" height={20} /></Panel>
      ) : data.pipelines.length === 0 ? (
        <Panel pad aria-label="Belum ada alur">
          <EmptyState message="Belum ada alur. Mulai dari kanvas kosong atau salin templat." action={canEdit ? <Button variant="primary" onClick={() => setOpen(true)}>Buat alur</Button> : undefined} />
        </Panel>
      ) : (
        <ul className={grid.grid} aria-label="Daftar alur">
          {data.pipelines.map((p) => (
            <li key={p.id}>
              <Panel pad aria-label={p.name}>
                <div className={grid.top}>
                  <div style={{ minWidth: 0 }}>
                    <h2 style={{ fontSize: 17 }}>{p.name}</h2>
                    <small>{KIND_LABEL[p.kind] ?? p.kind}</small>
                  </div>
                  <StatusBadge tone={pipelineTone(p.status)}>{PIPELINE_STATUS_LABEL[p.status]}</StatusBadge>
                </div>
                <p className={styles.mini} style={{ marginTop: 10 }}>
                  {p.active_version ? `Versi aktif v${p.active_version}` : "Belum ada versi aktif"}
                  {p.draft_version ? ` · draf v${p.draft_version}` : ""}
                </p>
                <dl className={grid.stats}>
                  <div><dt>Berjalan</dt><dd>{p.participants.running}</dd></div>
                  <div><dt>Selesai</dt><dd>{p.participants.done}</dd></div>
                  <div><dt>Dibatalkan</dt><dd>{p.participants.cancelled}</dd></div>
                </dl>
                <small>Diperbarui {fmtDateTime(p.updated_at)}</small>
                <div style={{ marginTop: 8 }}><RealSendBadge flow={`pipeline:${p.id}`} live={live} /></div>
                <div className={styles.row} style={{ marginTop: 12 }}>
                  <Button size="small" href={`/pipeline/${p.id}/editor`} icon={<Pencil size={14} aria-hidden="true" />}>Editor</Button>
                  <Button size="small" href={`/pipeline/${p.id}/pantau`} icon={<Eye size={14} aria-hidden="true" />} disabled={!p.active_version}>Pantau</Button>
                </div>
              </Panel>
            </li>
          ))}
        </ul>
      )}
      <CreatePipelineDialog open={open} onClose={() => setOpen(false)} list={data} />
    </>
  );
}
