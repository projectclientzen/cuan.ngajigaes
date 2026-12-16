"use client";

import { Pause, Play, RotateCcw, Ban } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Button, Dialog, Notice, useToast } from "@/components/ui";
import styles from "@/features/crm/crm.module.css";
import { mutate } from "@/features/crm/mutate";
import type { PipelineItem, VersionInfo } from "@/types/crm";

type Kind = "pause" | "resume" | "cancel" | "rollback";

const COPY: Record<Kind, { title: string; body: string; cta: string; tone?: "danger"; needReason: boolean }> = {
  pause: { title: "Jeda alur", body: "Alur berhenti memulai pekerjaan baru dan menahan antrean. Pembayaran dan pencabutan izin tetap diproses selama jeda.", cta: "Jeda alur", needReason: true },
  resume: { title: "Lanjutkan alur", body: "Izin, status bayar dan jatuh tempo setiap peserta diperiksa ulang sebelum berjalan lagi.", cta: "Lanjutkan", needReason: false },
  cancel: { title: "Batalkan sisa pekerjaan", body: "Seluruh peserta yang masih menunggu dibatalkan secara permanen. Tindakan ini tidak dapat diurungkan.", cta: "Batalkan sisa pekerjaan", tone: "danger", needReason: true },
  rollback: { title: "Kembalikan versi", body: "Versi lama menjadi aktif untuk pemicu BERIKUTNYA. Peserta yang sudah berjalan atau dibatalkan tidak berubah, dan pekerjaan yang dibatalkan tidak dihidupkan lagi.", cta: "Kembalikan versi", needReason: true },
};

export function PipelineControls({ pipeline, versions, onChanged }: { pipeline: Pick<PipelineItem, "id" | "status">; versions: VersionInfo[]; onChanged: () => void }) {
  const [kind, setKind] = useState<Kind | null>(null);
  const old = versions.filter((v) => v.status === "superseded");
  const hasActive = versions.some((v) => v.status === "active");
  return (
    <>
      <div className={styles.row}>
        {pipeline.status === "active" ? (
          <Button size="small" icon={<Pause size={14} aria-hidden="true" />} onClick={() => setKind("pause")}>
            Jeda
          </Button>
        ) : null}
        {pipeline.status === "paused" ? (
          <Button size="small" icon={<Play size={14} aria-hidden="true" />} onClick={() => setKind("resume")}>
            Lanjutkan
          </Button>
        ) : null}
        {hasActive ? (
          <Button size="small" tone="danger" icon={<Ban size={14} aria-hidden="true" />} onClick={() => setKind("cancel")}>
            Batalkan sisa
          </Button>
        ) : null}
        {old.length > 0 ? (
          <Button size="small" icon={<RotateCcw size={14} aria-hidden="true" />} onClick={() => setKind("rollback")}>
            Kembalikan versi
          </Button>
        ) : null}
      </div>
      {kind ? <ControlDialog kind={kind} pipelineId={pipeline.id} old={old} onClose={() => setKind(null)} onDone={() => { setKind(null); onChanged(); }} /> : null}
    </>
  );
}

function ControlDialog({ kind, pipelineId, old, onClose, onDone }: { kind: Kind; pipelineId: string; old: VersionInfo[]; onClose: () => void; onDone: () => void }) {
  const c = COPY[kind];
  const toast = useToast();
  const [reason, setReason] = useState("");
  const [target, setTarget] = useState(String(old[0]?.version ?? ""));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      await mutate(`/api/v1/pipelines/${pipelineId}/${kind}`, "POST", { reason: reason || undefined, ...(kind === "rollback" ? { target_version: Number(target) } : {}) });
      toast.show(c.title === "Jeda alur" ? "Alur dijeda" : kind === "resume" ? "Alur dilanjutkan" : kind === "cancel" ? "Sisa pekerjaan dibatalkan" : "Versi dikembalikan");
      onDone();
    } catch (x) {
      setErr((x as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open onClose={onClose} title={c.title}>
      <form onSubmit={submit}>
        <p>{c.body}</p>
        {kind === "rollback" ? (
          <label className={styles.field}>
            Versi tujuan
            <select value={target} onChange={(e) => setTarget(e.target.value)}>
              {old.map((v) => (
                <option key={v.id} value={v.version}>Versi {v.version}</option>
              ))}
            </select>
          </label>
        ) : null}
        <label className={styles.field}>
          Alasan{c.needReason ? "" : " (opsional)"}
          <textarea required={c.needReason} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
        </label>
        {err ? (
          <div style={{ marginTop: 12 }}>
            <Notice tone="red" live>{err}</Notice>
          </div>
        ) : null}
        <div className={styles.actions}>
          <Button onClick={onClose}>Batal</Button>
          <Button type="submit" variant="primary" tone={c.tone} disabled={busy || (c.needReason && !reason.trim())}>
            {busy ? "Memproses…" : c.cta}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
