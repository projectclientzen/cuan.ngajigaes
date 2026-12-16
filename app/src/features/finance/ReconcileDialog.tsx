"use client";

import { useId, useState, type FormEvent } from "react";
import { Button, Dialog, Notice, Row, useToast } from "@/components/ui";
import type { FinancePayout } from "@/types/api";
import { apiFetch } from "../api";
import shared from "../shared.module.css";
import { moneyText } from "./format";

/** Catat pemeriksaan rekonsiliasi pencairan: alasan, bukti dan hasil. Selisih dihitung server dari mutasi bank. */
export function ReconcileDialog({ payout, onClose, onSaved }: { payout: FinancePayout | null; onClose: () => void; onSaved: () => void }) {
  return (
    <Dialog open={payout !== null} onClose={onClose} title={payout ? `Rekonsiliasi ${payout.external_ref}` : "Rekonsiliasi"}>
      {payout ? <Form payout={payout} onClose={onClose} onSaved={onSaved} /> : null}
    </Dialog>
  );
}

function Form({ payout, onClose, onSaved }: { payout: FinancePayout; onClose: () => void; onSaved: () => void }) {
  const id = useId();
  const toast = useToast();
  const diff = Number(payout.difference ?? 0);
  const [outcome, setOutcome] = useState<"matched" | "difference_explained" | "difference_open">(diff === 0 ? "matched" : "difference_explained");
  const [reason, setReason] = useState("");
  const [evidence, setEvidence] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setFormError(null);
    if (reason.trim().length < 3) {
      setError("Alasan minimal 3 karakter.");
      return;
    }
    setBusy(true);
    try {
      await apiFetch(`/api/v1/finance/payouts/${encodeURIComponent(payout.id)}/reconcile`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ outcome, reason: reason.trim(), evidence_ref: evidence.trim() || undefined }),
      });
      toast.show("Hasil rekonsiliasi disimpan.");
      onSaved();
      onClose();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Gagal menyimpan. Coba lagi.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit} noValidate>
      {formError ? <Notice tone="red" live>{formError}</Notice> : null}
      <div className={shared.sub}>
        <Row label="Neto pencairan" value={moneyText(payout.net)} />
        <Row label="Tercatat di bank" value={moneyText(payout.bank_amount)} />
        <Row label="Selisih" variant="subtotal" value={moneyText(payout.difference)} />
      </div>
      <label className={shared.field}>
        <span className={shared.lbl}>Hasil pemeriksaan</span>
        <select value={outcome} onChange={(e) => setOutcome(e.target.value as typeof outcome)}>
          {diff === 0 ? <option value="matched">Cocok dengan mutasi bank</option> : null}
          {diff !== 0 ? <option value="difference_explained">Selisih dijelaskan</option> : null}
          {diff !== 0 ? <option value="difference_open">Selisih belum dijelaskan</option> : null}
        </select>
      </label>
      <label className={shared.field}>
        <span className={shared.lbl}>Alasan</span>
        <input type="text" maxLength={500} value={reason} onChange={(e) => { setReason(e.target.value); setError(null); }} aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-r` : undefined} className={error ? shared.invalid : undefined} />
        {error ? <span id={`${id}-r`} className={shared.err} role="alert">{error}</span> : null}
      </label>
      <label className={shared.field}>
        <span className={shared.lbl}>Bukti (opsional)</span>
        <input type="text" maxLength={200} value={evidence} onChange={(e) => setEvidence(e.target.value)} placeholder="Nomor mutasi atau tautan berkas" />
      </label>
      <div className={shared.sub} />
      <Button variant="primary" type="submit" wide disabled={busy}>{busy ? "Menyimpan…" : "Simpan hasil"}</Button>
    </form>
  );
}
