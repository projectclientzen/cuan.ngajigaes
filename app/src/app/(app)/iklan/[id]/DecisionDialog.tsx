"use client";

import { useId, useState, type FormEvent } from "react";
import { Button, Dialog, Notice } from "@/components/ui";
import type { DecisionChoice, DecisionRecord, DecisionResponse } from "@/types/api";
import type { AdSuggestion } from "@/types/saran";
import { ApiRequestError, apiFetch, newIdempotencyKey } from "@/features/api";
import { addDaysIso, longDateLabel } from "@/features/period";
import shared from "@/features/shared.module.css";

export const CHOICE_LABEL: Record<DecisionChoice, string> = { approve: "Setuju", reject: "Tolak", defer: "Tunda" };
const CHOICES: DecisionChoice[] = ["approve", "reject", "defer"];

interface Props {
  adId: string;
  adName: string;
  today: string;
  suggestion?: AdSuggestion | null;
  pics?: { id: string; name: string }[];
  onSaved: (d: DecisionRecord) => void;
}

export function DecisionDialog({ open, onClose, ...rest }: Props & { open: boolean; onClose: () => void }) {
  return (
    <Dialog open={open} onClose={onClose} title="Catat keputusan">
      <DecisionForm {...rest} onClose={onClose} />
    </Dialog>
  );
}

function DecisionForm({ adId, adName, today, suggestion, pics = [], onSaved, onClose }: Props & { onClose: () => void }) {
  const id = useId();
  // Satu kunci per pembukaan dialog: kirim ulang karena jaringan tidak menggandakan catatan.
  const [key] = useState(newIdempotencyKey);
  const [choice, setChoice] = useState<DecisionChoice | null>(null);
  const [reason, setReason] = useState("");
  const [reviewAt, setReviewAt] = useState("");
  const [pic, setPic] = useState("");
  const [applied, setApplied] = useState(false);
  const canApply = choice === "approve" && (suggestion?.action === "increase" || suggestion?.action === "reduce");
  const held = suggestion?.action === "data_hold";
  const [errors, setErrors] = useState<{ choice?: string; reason?: string }>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const next: typeof errors = {};
    if (!choice) next.choice = "Pilih salah satu tindakan.";
    if (reason.trim().length < 3) next.reason = "Alasan wajib diisi, minimal 3 karakter.";
    setErrors(next);
    if (next.choice || next.reason || !choice) return;
    setBusy(true);
    setFormError(null);
    try {
      const res = await apiFetch<DecisionResponse>("/api/v1/decisions", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": key },
        body: JSON.stringify({
          ad_id: adId,
          choice,
          reason: reason.trim(),
          review_at: reviewAt || undefined,
          suggestion_key: suggestion?.key,
          pic_id: pic || undefined,
          applied: canApply && applied ? true : undefined,
        }),
      });
      onSaved(res.decision);
      onClose();
    } catch (err) {
      setFormError(err instanceof ApiRequestError || err instanceof Error ? err.message : "Gagal menyimpan. Coba lagi.");
    } finally {
      setBusy(false);
    }
  }

  const choiceErr = `${id}-choice-err`;
  const reasonErr = `${id}-reason-err`;
  return (
    <form onSubmit={submit} noValidate>
      <p>{adName}</p>
      {suggestion ? (
        <Notice tone="info">{`Saran saat ini: ${suggestion.title}. Aturan ${suggestion.rule_version}, tinjau ${suggestion.review_at}.`}</Notice>
      ) : null}
      {held ? <Notice tone="amber">Saran ditahan karena kualitas data. Setuju tidak tersedia; Anda masih bisa menolak atau menunda.</Notice> : null}
      {formError ? (
        <Notice tone="red" live>
          {formError}
        </Notice>
      ) : null}
      <fieldset className={`${shared.fieldset} ${shared.field}`} aria-describedby={errors.choice ? choiceErr : undefined} role="radiogroup" aria-required="true">
        <legend>Tindakan</legend>
        <div className={shared.radios}>
          {CHOICES.map((c) => (
            <label key={c} className={shared.radio}>
              <input type="radio" name={`${id}-choice`} value={c} checked={choice === c} disabled={held && c === "approve"} onChange={() => { setChoice(c); setErrors((x) => ({ ...x, choice: undefined })); }} />
              <span>{CHOICE_LABEL[c]}</span>
            </label>
          ))}
        </div>
        {errors.choice ? (
          <span id={choiceErr} className={shared.err} role="alert">
            {errors.choice}
          </span>
        ) : null}
      </fieldset>
      <label className={shared.field}>
        <span className={shared.lbl}>Alasan</span>
        <textarea
          rows={3}
          maxLength={300}
          value={reason}
          onChange={(e) => {
            setReason(e.target.value);
            setErrors((x) => ({ ...x, reason: undefined }));
          }}
          aria-required="true"
          aria-invalid={errors.reason ? true : undefined}
          aria-describedby={errors.reason ? reasonErr : undefined}
          className={errors.reason ? shared.invalid : undefined}
        />
        {errors.reason ? (
          <span id={reasonErr} className={shared.err} role="alert">
            {errors.reason}
          </span>
        ) : null}
      </label>
      <label className={shared.field}>
        <span className={shared.lbl}>Tanggal tinjau (opsional)</span>
        <select value={reviewAt} onChange={(e) => setReviewAt(e.target.value)}>
          <option value="">Tanpa tanggal tinjau</option>
          {[3, 7, 14].map((n) => (
            <option key={n} value={addDaysIso(today, n)}>
              {`${n} hari lagi, ${longDateLabel(addDaysIso(today, n))}`}
            </option>
          ))}
        </select>
      </label>
      {pics.length > 0 ? (
        <label className={shared.field}>
          <span className={shared.lbl}>PIC tindak lanjut</span>
          <select value={pic} onChange={(e) => setPic(e.target.value)}>
            <option value="">Saya sendiri</option>
            {pics.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {canApply ? (
        <label className={shared.radio}>
          <input type="checkbox" checked={applied} onChange={(e) => setApplied(e.target.checked)} />
          <span>Perubahan ini sudah saya lakukan manual di Ads Manager</span>
        </label>
      ) : null}
      <Button variant="primary" type="submit" wide disabled={busy}>
        {busy ? "Menyimpan…" : "Simpan keputusan"}
      </Button>
      <small>Catatan internal. Tidak mengubah iklan di Meta.</small>
    </form>
  );
}
