"use client";

import { ChevronRight, OctagonAlert, Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { PageHeader } from "@/components/PageHeader";
import { Button, Dialog, EmptyState, Notice, Panel, Skeleton, StatusBadge, useToast } from "@/components/ui";
import { fmtDateTime, num } from "@/domain/format";
import { useApi } from "@/features/api";
import { MutationError, mutate } from "@/features/crm/mutate";
import { KIND_LABEL, PIPELINE_STATUS_LABEL, pipelineTone } from "@/features/crm/labels";
import { LoadError } from "@/features/ui";
import { BroadcastForm, type FormValues } from "@/features/woowa/BroadcastForm";
import { broadcastTone, modeTone } from "@/features/woowa/labels";
import { EmergencyStopDialog, RecoverDialog } from "@/features/woowa/SenderDialogs";
import { UnresolvedPanel } from "@/features/woowa/UnresolvedPanel";
import styles from "@/features/woowa/woowa.module.css";
import type { PipelineList } from "@/types/crm";
import type { BroadcastDto, BroadcastList, BroadcastOptions, UnresolvedDto } from "@/types/woowa";

export function BroadcastListView({ canWrite, canControl, canApprove, canPipelines }: { canWrite: boolean; canControl: boolean; canApprove: boolean; canPipelines: boolean }) {
  const { data, error, loading, reload } = useApi<BroadcastList>("/api/v1/broadcasts", { revalidateOn: ["contact"] });
  const pipes = useApi<PipelineList>(canPipelines ? "/api/v1/pipelines" : null);
  const unresolved = useApi<UnresolvedDto>("/api/v1/woowa/unresolved", { revalidateOn: ["contact"] });
  const refresh = () => { reload(); unresolved.reload(); };
  const [create, setCreate] = useState(false);
  const [stop, setStop] = useState(false);
  const [recover, setRecover] = useState(false);
  const halted = data?.sender.halted ?? false;

  return (
    <>
      <PageHeader
        title="Broadcast"
        sub={data?.sender.send_enabled ? "WooWa Eco · Server membuka kirim nyata; tiap alur punya saklar di Pengaturan." : "WooWa Eco · Simulasi tanpa pengiriman pesan."}
        actions={
          <>
            {canControl && data && !halted ? (
              <Button tone="danger" icon={<OctagonAlert size={16} aria-hidden="true" />} onClick={() => setStop(true)}>Henti darurat</Button>
            ) : null}
            {canWrite ? <Button variant="primary" icon={<Plus size={16} aria-hidden="true" />} onClick={() => setCreate(true)}>Buat draf</Button> : null}
          </>
        }
      />
      {halted && data ? (
        <div className={styles.halt}>
          <Notice tone="red" live>{`Pengiriman dihentikan${data.sender.reason ? `: ${data.sender.reason}` : ""}. Semua pesan ditahan${data.sender.unresolved ? `; ${data.sender.unresolved} pesan belum diketahui hasilnya` : ""}.`}</Notice>
          {canApprove ? <Button onClick={() => setRecover(true)}>Pulihkan pengiriman</Button> : <small>Hanya pemilik yang dapat memulihkan pengiriman.</small>}
        </div>
      ) : null}
      <UnresolvedPanel data={unresolved.data} canResolve={canApprove} onDone={refresh} />
      {error ? (
        <LoadError error={error} onRetry={reload} what="daftar broadcast" />
      ) : loading || !data ? (
        <Panel pad aria-label="Memuat broadcast"><Skeleton width="50%" height={20} /></Panel>
      ) : (
        <>
          <div className={styles.cols}>
            <Panel title="Draf broadcast" pad>
              {data.items.length === 0 ? (
                <EmptyState message="Belum ada draf. Pilih produk yang ingin ditawarkan, lalu periksa audiens sebelum menyimpan." />
              ) : (
                <ul className={styles.list} aria-label="Daftar broadcast">
                  {data.items.map((b) => <BroadcastItem key={b.id} b={b} />)}
                </ul>
              )}
            </Panel>
            <Panel title="Kelayakan kontak" pad>
              <div className={styles.kv}><span>Kontak tercatat</span><b>{num(data.eligibility.contacts)}</b></div>
              <div className={styles.kv}><span>Izin promosi aktif</span><b>{num(data.eligibility.granted)}</b></div>
              <div className={styles.kv}><span>Tanpa izin</span><b>{num(data.eligibility.not_granted)}</b></div>
              <Notice>Pembeli produk tujuan dikecualikan dari pratinjau.</Notice>
            </Panel>
          </div>
          {canPipelines ? (
            <Panel title="Alur otomatis" pad>
              {pipes.data ? (
                <ul className={styles.list} aria-label="Alur otomatis">
                  {pipes.data.pipelines.map((p) => (
                    <li key={p.id} className={styles.link}>
                      <div style={{ minWidth: 0 }}>
                        <span>{p.name}</span>
                        <small className={styles.muted} style={{ display: "block" }}>{KIND_LABEL[p.kind] ?? p.kind} · <StatusBadge tone={pipelineTone(p.status)}>{PIPELINE_STATUS_LABEL[p.status]}</StatusBadge></small>
                      </div>
                      <Link href={`/pipeline/${p.id}/editor`}>Buka editor <ChevronRight size={16} aria-hidden="true" /></Link>
                    </li>
                  ))}
                </ul>
              ) : (
                <Skeleton width="40%" height={16} />
              )}
            </Panel>
          ) : null}
        </>
      )}
      <CreateDialog open={create} onClose={() => setCreate(false)} />
      <EmergencyStopDialog open={stop} onClose={() => setStop(false)} onDone={refresh} />
      <RecoverDialog open={recover} onClose={() => setRecover(false)} onDone={refresh} unresolved={data?.sender.unresolved ?? 0} />
    </>
  );
}

function BroadcastItem({ b }: { b: BroadcastDto }) {
  const c = b.audience_counts;
  return (
    <li className={styles.item}>
      <div className={styles.main}>
        <Link href={`/broadcast/${b.id}`}>{b.name}</Link>
        <small className={styles.muted}>
          {b.template.title} · {c ? `${num(c.eligible)} calon penerima` : "Audiens belum diperiksa"} · v{b.version}
        </small>
        <small className={styles.muted}>Diperbarui {fmtDateTime(b.updated_at)}</small>
      </div>
      <div className={styles.badges}>
        <StatusBadge tone={modeTone(b.mode)}>{b.mode_label}</StatusBadge>
        <StatusBadge tone={broadcastTone(b.status)}>{b.status_label}</StatusBadge>
      </div>
    </li>
  );
}

function CreateDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Dialog open={open} onClose={onClose} title="Buat draf broadcast" size="lg" fullOnMobile>
      <CreateForm />
    </Dialog>
  );
}

function CreateForm() {
  const router = useRouter();
  const toast = useToast();
  const opts = useApi<BroadcastOptions>("/api/v1/broadcasts/options");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function submit(v: FormValues) {
    setBusy(true);
    setErr(null);
    try {
      const b = await mutate<BroadcastDto>("/api/v1/broadcasts", "POST", v);
      toast.show("Draf dibuat");
      router.push(`/broadcast/${b.id}`);
    } catch (e) {
      setErr(e instanceof MutationError ? e.message : "Gagal membuat draf. Coba lagi.");
      setBusy(false);
    }
  }
  if (opts.error) return <Notice tone="red" live>{opts.error.message}</Notice>;
  if (!opts.data) return <Skeleton width="60%" height={20} />;
  return (
    <>
      {err ? <div style={{ marginBottom: 10 }}><Notice tone="red" live>{err}</Notice></div> : null}
      <BroadcastForm options={opts.data} busy={busy} submitLabel="Simpan draf" onSubmit={submit} />
    </>
  );
}
