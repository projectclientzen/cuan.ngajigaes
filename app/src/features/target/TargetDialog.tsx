"use client";

import { useId, useMemo, useState, type FormEvent } from "react";
import { Button, Dialog, Notice, Row, useToast } from "@/components/ui";
import { pct, rp } from "@/domain/format";
import { computeTarget } from "@/domain/target";
import type { TargetDetail, TargetResponse } from "@/types/api";
import { ApiRequestError, apiFetch } from "../api";
import shared from "../shared.module.css";

const MONTH_NAMES = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"];

export const monthLabel = (month: string): string => MONTH_NAMES[Number(month.slice(5, 7)) - 1] ?? month;

const MIN_GOAL = 100_000;

/** Dialog ubah target bulanan dengan pratinjau dampak langsung. */
export function TargetDialog({ open, onClose, target, onSaved }: { open: boolean; onClose: () => void; target: TargetDetail; onSaved: () => void }) {
  return (
    <Dialog open={open} onClose={onClose} title={`Target ${monthLabel(target.month)} ${target.month.slice(0, 4)}`}>
      <TargetForm target={target} onClose={onClose} onSaved={onSaved} />
    </Dialog>
  );
}

function TargetForm({ target, onClose, onSaved }: { target: TargetDetail; onClose: () => void; onSaved: () => void }) {
  const id = useId();
  const toast = useToast();
  const [goal, setGoal] = useState(String(Number(target.goal)));
  const [reason, setReason] = useState("");
  const [revision, setRevision] = useState(target.revision);
  const [busy, setBusy] = useState(false);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);

  const value = goal.trim() === "" ? NaN : Number(goal);
  const valid = Number.isInteger(value) && value >= MIN_GOAL;
  const calc = useMemo(
    () =>
      valid
        ? computeTarget({ goal: value, actual: Number(target.actual), orders: target.orders, daysInMonth: target.days_in_month, daysClosed: target.days_closed })
        : null,
    [valid, value, target.actual, target.orders, target.days_in_month, target.days_closed],
  );

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid) {
      setFieldError(Number.isFinite(value) && Number.isInteger(value) ? `Target minimal ${rp(MIN_GOAL)}.` : "Masukkan bilangan bulat rupiah, minimal Rp100.000.");
      return;
    }
    setBusy(true);
    try {
      await apiFetch<TargetResponse>(`/api/v1/targets/${target.month}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ goal: value, revision, reason: reason.trim() || undefined }),
      });
      toast.show(`Target ${monthLabel(target.month)} diperbarui.`);
      onSaved();
      onClose();
    } catch (err) {
      if (err instanceof ApiRequestError && err.kind === "conflict") setConflict(true);
      else if (err instanceof ApiRequestError && err.kind === "validation") setFieldError(err.message);
      else setFieldError(err instanceof Error ? err.message : "Gagal menyimpan. Coba lagi.");
    } finally {
      setBusy(false);
    }
  }

  async function refresh() {
    try {
      const r = await apiFetch<TargetResponse>("/api/v1/targets");
      setRevision(r.target.revision);
      setConflict(false);
      onSaved();
    } catch (err) {
      setFieldError(err instanceof Error ? err.message : "Gagal memuat ulang.");
    }
  }

  const errId = `${id}-err`;
  return (
    <form onSubmit={submit} noValidate>
      {conflict ? (
        <Notice tone="amber" live>
          Target sudah diubah oleh pengguna lain. Isian Anda dipertahankan.{" "}
          <Button variant="link" size="small" onClick={refresh}>
            Muat ulang
          </Button>
        </Notice>
      ) : null}
      <label className={shared.field} style={conflict ? { marginTop: 16 } : undefined}>
        <span className={shared.lbl}>Target omzet lunas (Rp)</span>
        <input
          type="number"
          inputMode="numeric"
          min={MIN_GOAL}
          step={1}
          max={999999999999}
          value={goal}
          onChange={(e) => {
            setGoal(e.target.value);
            setFieldError(null);
          }}
          aria-invalid={fieldError ? true : undefined}
          aria-describedby={fieldError ? errId : undefined}
          className={fieldError ? shared.invalid : undefined}
          required
        />
        {fieldError ? (
          <span id={errId} className={shared.err} role="alert">
            {fieldError}
          </span>
        ) : null}
      </label>
      <div className={shared.sub}>
        <Row label="Realisasi" value={rp(Number(target.actual))} />
        <Row label="Pencapaian" value={calc?.pct != null ? pct(calc.pct) : "—"} />
        <Row
          label="Perlu per hari"
          sub={calc ? `${calc.daysLeft} hari tersisa` : undefined}
          value={calc ? (calc.dailyNeed === null ? "—" : rp(calc.dailyNeed)) : "—"}
        />
      </div>
      <label className={shared.field}>
        <span className={shared.lbl}>Alasan perubahan (opsional)</span>
        <input type="text" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} />
      </label>
      <Button variant="primary" type="submit" wide disabled={busy}>
        {busy ? "Menyimpan…" : "Simpan target"}
      </Button>
    </form>
  );
}
