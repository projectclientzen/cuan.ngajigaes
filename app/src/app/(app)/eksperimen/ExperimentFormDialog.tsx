"use client";

import { Plus, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Button, Dialog, Notice, useToast } from "@/components/ui";
import { DEFAULT_MIN_EVIDENCE, EXPERIMENT_KIND_LABEL, EXPERIMENT_KINDS } from "@/domain/produk";
import type { ExperimentDetailResponse, ExperimentKind, ExperimentMaterialInput } from "@/types/produk";
import { ApiRequestError, apiFetch, newIdempotencyKey } from "@/features/api";
import shared from "@/features/shared.module.css";
import styles from "./eksperimen.module.css";

type AdOption = { id: string; name: string; in_use_by: string | null };

export type FormMode =
  | { kind: "create"; productId: string; productName: string; adOptions: AdOption[] | null }
  | { kind: "edit"; detail: ExperimentDetailResponse };

export function ExperimentFormDialog({ open, onClose, mode, onSaved }: { open: boolean; onClose: () => void; mode: FormMode; onSaved: () => void }) {
  const title = mode.kind === "create" ? `Eksperimen baru · ${mode.productName}` : `Ubah ${mode.detail.experiment.id}`;
  return (
    <Dialog open={open} onClose={onClose} title={title} size="lg" fullOnMobile>
      {open ? <Form mode={mode} onClose={onClose} onSaved={onSaved} /> : null}
    </Dialog>
  );
}

const nOrNull = (s: string): number | null => (s.trim() === "" ? null : Number(s));

function Form({ mode, onClose, onSaved }: { mode: FormMode; onClose: () => void; onSaved: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const edit = mode.kind === "edit" ? mode.detail : null;
  const e = edit?.experiment;
  const [key] = useState(newIdempotencyKey);
  const [revision, setRevision] = useState(e?.revision ?? 1);
  const [title, setTitle] = useState(e?.title ?? "");
  const [hypothesis, setHypothesis] = useState(e?.hypothesis ?? "");
  const [variable, setVariable] = useState(e?.variable ?? "");
  const [kind, setKind] = useState<ExperimentKind>(e?.kind ?? "creative");
  const [startsOn, setStartsOn] = useState(e?.starts_on ?? "");
  const [endsOn, setEndsOn] = useState(e?.ends_on ?? "");
  const [cap, setCap] = useState(e ? e.spend_cap : "");
  const [loss, setLoss] = useState(e ? e.loss_limit : "");
  const [cpa, setCpa] = useState(e?.target_cpa ?? "");
  const [capacity, setCapacity] = useState(e?.capacity ? String(e.capacity) : "");
  const [minOrders, setMinOrders] = useState(String(e?.min_evidence.min_orders ?? DEFAULT_MIN_EVIDENCE.min_orders));
  const [minDays, setMinDays] = useState(String(e?.min_evidence.min_days ?? DEFAULT_MIN_EVIDENCE.min_days));
  const [reviewOn, setReviewOn] = useState(e?.review_on ?? "");
  const [reviewNote, setReviewNote] = useState(e?.review_note ?? "");
  const [mats, setMats] = useState<ExperimentMaterialInput[]>(
    edit ? edit.materials.map((m) => ({ arm: m.arm, label: m.label, ad_id: m.ad_id, note: m.note })) : [{ arm: "control", label: "", ad_id: null }],
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);

  const status = e?.status ?? "draft";
  const closed = status === "concluded" || status === "cancelled";
  const open = status === "running" || status === "paused";
  const lockedCore = open || closed; // hipotesis, variabel, jenis, pagu, materi
  const lockedAll = closed; // selain tinjauan
  const ads = mode.kind === "create" ? mode.adOptions : edit?.ad_options ?? null;

  async function submit(ev: FormEvent) {
    ev.preventDefault();
    setBusy(true);
    setError(null);
    const common = {
      title, hypothesis, variable, kind,
      starts_on: startsOn || null, ends_on: endsOn || null,
      spend_cap: cap === "" ? 0 : Number(cap), loss_limit: loss === "" ? 0 : Number(loss),
      target_cpa: nOrNull(String(cpa)), capacity: nOrNull(capacity),
      min_evidence: { min_orders: Number(minOrders), min_days: Number(minDays) },
      review_on: reviewOn || null,
      materials: mats.filter((m) => m.label.trim() !== "").map((m) => ({ arm: m.arm, label: m.label.trim(), ad_id: m.ad_id || null, note: m.note || null })),
    };
    try {
      if (mode.kind === "create") {
        const r = await apiFetch<ExperimentDetailResponse>("/api/v1/experiments", {
          method: "POST",
          headers: { "Content-Type": "application/json", "Idempotency-Key": key },
          body: JSON.stringify({ ...common, product_id: mode.productId }),
        });
        toast.show(`Eksperimen ${r.experiment.id} dibuat sebagai draf.`);
        onClose();
        router.push(`/eksperimen/${r.experiment.id}`);
        return;
      }
      let body: Record<string, unknown>;
      if (closed) body = { revision, review_on: reviewOn || null, review_note: reviewNote || null };
      else if (open) body = { revision, title, ends_on: common.ends_on, loss_limit: common.loss_limit, target_cpa: common.target_cpa, capacity: common.capacity, min_evidence: common.min_evidence, review_on: common.review_on, review_note: reviewNote || null };
      else body = { revision, ...common, review_note: reviewNote || null };
      await apiFetch<ExperimentDetailResponse>(`/api/v1/experiments/${e!.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      toast.show("Eksperimen diperbarui.");
      onSaved();
      onClose();
    } catch (err) {
      if (err instanceof ApiRequestError && err.kind === "conflict" && mode.kind === "edit") setConflict(true);
      else setError(err instanceof Error ? err.message : "Gagal menyimpan. Coba lagi.");
    } finally {
      setBusy(false);
    }
  }

  async function refresh() {
    if (!e) return;
    try {
      const r = await apiFetch<ExperimentDetailResponse>(`/api/v1/experiments/${e.id}`);
      setRevision(r.experiment.revision);
      setConflict(false);
      // Tidak memuat ulang halaman: dialog tetap terbuka dengan isian pengguna; data halaman menyusul lewat pembaruan langsung.
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal memuat ulang.");
    }
  }

  const setMat = (i: number, patch: Partial<ExperimentMaterialInput>) => setMats(mats.map((m, j) => (j === i ? { ...m, ...patch } : m)));
  const dis = (core: boolean) => (core ? lockedCore : lockedAll);

  return (
    <form onSubmit={submit} noValidate>
      {conflict ? (
        <Notice tone="amber" live>
          Eksperimen sudah diubah oleh pengguna lain. Isian Anda dipertahankan.{" "}
          <Button variant="link" size="small" onClick={refresh}>
            Muat ulang revisi
          </Button>
        </Notice>
      ) : null}
      {error ? (
        <Notice tone="red" live>
          {error}
        </Notice>
      ) : null}
      {lockedCore && !closed ? <Notice>Setelah dimulai, hipotesis, variabel, jenis, pagu dan materi terkunci supaya hasil tetap dapat dibandingkan.</Notice> : null}
      {closed ? <Notice>Eksperimen sudah ditutup. Hanya jadwal dan catatan tinjauan yang bisa diubah.</Notice> : null}

      <label className={shared.field}>
        <span className={shared.lbl}>Judul</span>
        <input type="text" value={title} maxLength={120} disabled={dis(false)} onChange={(x) => setTitle(x.target.value)} />
      </label>
      <label className={shared.field}>
        <span className={shared.lbl}>Hipotesis</span>
        <textarea value={hypothesis} maxLength={600} disabled={dis(true)} onChange={(x) => setHypothesis(x.target.value)} />
      </label>
      <label className={shared.field}>
        <span className={shared.lbl}>Variabel yang diuji</span>
        <input type="text" value={variable} maxLength={200} disabled={dis(true)} onChange={(x) => setVariable(x.target.value)} />
      </label>
      <label className={shared.field}>
        <span className={shared.lbl}>Jenis tes</span>
        <select value={kind} disabled={dis(true)} onChange={(x) => setKind(x.target.value as ExperimentKind)}>
          {EXPERIMENT_KINDS.map((k) => (
            <option key={k} value={k}>
              {EXPERIMENT_KIND_LABEL[k]}
            </option>
          ))}
        </select>
      </label>
      <div className={styles.two}>
        <label className={shared.field}>
          <span className={shared.lbl}>Mulai</span>
          <input type="date" value={startsOn} disabled={dis(true)} onChange={(x) => setStartsOn(x.target.value)} />
        </label>
        <label className={shared.field}>
          <span className={shared.lbl}>Selesai (rencana)</span>
          <input type="date" value={endsOn} disabled={dis(false)} onChange={(x) => setEndsOn(x.target.value)} />
        </label>
      </div>
      <div className={styles.two}>
        <label className={shared.field}>
          <span className={shared.lbl}>Pagu (Rp)</span>
          <input type="number" min={1} step={1} value={cap} disabled={dis(true)} onChange={(x) => setCap(x.target.value)} />
        </label>
        <label className={shared.field}>
          <span className={shared.lbl}>Batas rugi (Rp)</span>
          <input type="number" min={1} step={1} value={loss} disabled={dis(false)} onChange={(x) => setLoss(x.target.value)} />
        </label>
      </div>
      <div className={styles.two}>
        <label className={shared.field}>
          <span className={shared.lbl}>Target CPA (Rp, opsional)</span>
          <input type="number" min={1} step={1} value={cpa} disabled={dis(false)} onChange={(x) => setCpa(x.target.value)} />
        </label>
        <label className={shared.field}>
          <span className={shared.lbl}>Kapasitas order (opsional)</span>
          <input type="number" min={1} step={1} value={capacity} disabled={dis(false)} onChange={(x) => setCapacity(x.target.value)} />
        </label>
      </div>
      <div className={styles.two}>
        <label className={shared.field}>
          <span className={shared.lbl}>Minimum order lunas</span>
          <input type="number" min={1} step={1} value={minOrders} disabled={dis(false)} onChange={(x) => setMinOrders(x.target.value)} />
        </label>
        <label className={shared.field}>
          <span className={shared.lbl}>Minimum hari</span>
          <input type="number" min={1} step={1} value={minDays} disabled={dis(false)} onChange={(x) => setMinDays(x.target.value)} />
        </label>
      </div>
      <label className={shared.field}>
        <span className={shared.lbl}>Tinjauan berikutnya</span>
        <input type="date" value={reviewOn} onChange={(x) => setReviewOn(x.target.value)} />
      </label>
      {mode.kind === "edit" ? (
        <label className={shared.field}>
          <span className={shared.lbl}>Catatan tinjauan</span>
          <input type="text" value={reviewNote} maxLength={500} onChange={(x) => setReviewNote(x.target.value)} />
        </label>
      ) : null}

      <fieldset className={`${shared.fieldset} ${shared.field}`}>
        <legend>Materi yang diuji</legend>
        <div className={styles.mats}>
          {mats.map((m, i) => (
            <div key={i} className={styles.mat}>
              <select aria-label={`Peran materi ${i + 1}`} value={m.arm} disabled={dis(true)} onChange={(x) => setMat(i, { arm: x.target.value as "control" | "variant" })}>
                <option value="control">Pembanding</option>
                <option value="variant">Varian</option>
              </select>
              <input aria-label={`Nama materi ${i + 1}`} type="text" placeholder="Nama materi" value={m.label} maxLength={120} disabled={dis(true)} onChange={(x) => setMat(i, { label: x.target.value })} />
              <select aria-label={`Iklan materi ${i + 1}`} value={m.ad_id ?? ""} disabled={dis(true) || ads === null} onChange={(x) => setMat(i, { ad_id: x.target.value || null })}>
                <option value="">Belum dikaitkan</option>
                {(ads ?? []).map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.id} · {a.name}
                    {a.in_use_by && a.in_use_by !== e?.id ? ` (dipakai ${a.in_use_by})` : ""}
                  </option>
                ))}
              </select>
              <Button size="small" aria-label={`Hapus materi ${i + 1}`} disabled={dis(true)} icon={<Trash2 size={15} aria-hidden="true" />} onClick={() => setMats(mats.filter((_, j) => j !== i))} />
            </div>
          ))}
          {!lockedCore && mats.length < 8 ? (
            <Button size="small" icon={<Plus size={15} aria-hidden="true" />} onClick={() => setMats([...mats, { arm: "variant", label: "", ad_id: null }])}>
              Tambah materi
            </Button>
          ) : null}
        </div>
        {ads === null ? <small className={shared.hint}>Mengaitkan iklan butuh akses data iklan.</small> : <small className={shared.hint}>Satu iklan hanya boleh menjadi materi satu eksperimen terbuka.</small>}
      </fieldset>

      <Button variant="primary" type="submit" wide disabled={busy}>
        {busy ? "Menyimpan…" : mode.kind === "create" ? "Simpan sebagai draf" : "Simpan perubahan"}
      </Button>
    </form>
  );
}
