"use client";

import { useId, useState, type FormEvent } from "react";
import { Button, Dialog, Notice, useToast } from "@/components/ui";
import type { FinanceExpense } from "@/types/api";
import { ApiRequestError, apiFetch } from "../api";
import shared from "../shared.module.css";
import { EXPENSE_CATEGORIES, moneyText } from "./format";

/** Catat biaya manual: jenis, tanggal, jumlah, sumber dan referensi/bukti (PRD frontend 5). */
export function ExpenseDialog({ open, onClose, defaultDate, onSaved }: { open: boolean; onClose: () => void; defaultDate: string; onSaved: () => void }) {
  return (
    <Dialog open={open} onClose={onClose} title="Catat biaya" fullOnMobile>
      <ExpenseForm defaultDate={defaultDate} onClose={onClose} onSaved={onSaved} />
    </Dialog>
  );
}

function ExpenseForm({ defaultDate, onClose, onSaved }: { defaultDate: string; onClose: () => void; onSaved: () => void }) {
  const id = useId();
  const toast = useToast();
  const [category, setCategory] = useState("other_operating");
  const [date, setDate] = useState(defaultDate);
  const [amount, setAmount] = useState("");
  const [ref, setRef] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const next: Record<string, string> = {};
    const n = amount.trim() === "" ? NaN : Number(amount);
    if (!Number.isInteger(n) || n < 0) next.amount = "Masukkan bilangan bulat rupiah, minimal 0.";
    if (!date) next.date = "Pilih tanggal pembukuan.";
    if (!ref.trim()) next.ref = "Isi nomor referensi atau keterangan bukti.";
    setErrors(next);
    setFormError(null);
    if (Object.keys(next).length) return;
    setBusy(true);
    try {
      await apiFetch<{ expense: FinanceExpense }>("/api/v1/finance/expenses", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ category, amount: n, booked_on: date, external_ref: ref.trim(), note: note.trim() || undefined }),
      });
      toast.show(`Biaya ${moneyText(String(n))} dicatat.`);
      onSaved();
      onClose();
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 409) setErrors({ ref: "Referensi ini sudah dipakai untuk biaya lain. Satu biaya hanya dicatat sekali." });
      else setFormError(err instanceof Error ? err.message : "Gagal menyimpan. Coba lagi.");
    } finally {
      setBusy(false);
    }
  }

  const err = (k: string) => (errors[k] ? <span id={`${id}-${k}`} className={shared.err} role="alert">{errors[k]}</span> : null);
  const bad = (k: string) => ({ "aria-invalid": errors[k] ? true : undefined, "aria-describedby": errors[k] ? `${id}-${k}` : undefined, className: errors[k] ? shared.invalid : undefined });
  return (
    <form onSubmit={submit} noValidate>
      {formError ? <Notice tone="red" live>{formError}</Notice> : null}
      <label className={shared.field}>
        <span className={shared.lbl}>Jenis biaya</span>
        <select value={category} onChange={(e) => setCategory(e.target.value)}>
          <optgroup label="Biaya variabel (mengikuti penjualan)">
            {EXPENSE_CATEGORIES.filter((c) => c.cls === "variable").map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
          </optgroup>
          <optgroup label="Beban operasional">
            {EXPENSE_CATEGORIES.filter((c) => c.cls === "operating").map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
          </optgroup>
        </select>
      </label>
      <label className={shared.field}>
        <span className={shared.lbl}>Tanggal pembukuan</span>
        <input type="date" value={date} max={defaultDate} onChange={(e) => setDate(e.target.value)} required {...bad("date")} />
        {err("date")}
      </label>
      <label className={shared.field}>
        <span className={shared.lbl}>Jumlah (Rp)</span>
        <input type="number" inputMode="numeric" min={0} step={1} value={amount} onChange={(e) => setAmount(e.target.value)} required {...bad("amount")} />
        <span className={shared.hint}>Rp0 sah bila memang tidak ada biaya. Itu berbeda dari belum dicatat.</span>
        {err("amount")}
      </label>
      <label className={shared.field}>
        <span className={shared.lbl}>Referensi atau bukti</span>
        <input type="text" maxLength={80} value={ref} onChange={(e) => setRef(e.target.value)} placeholder="Nomor invoice atau mutasi" required {...bad("ref")} />
        {err("ref")}
      </label>
      <label className={shared.field}>
        <span className={shared.lbl}>Sumber</span>
        <input type="text" value="Input manual" readOnly aria-readonly="true" />
      </label>
      <label className={shared.field}>
        <span className={shared.lbl}>Catatan (opsional)</span>
        <input type="text" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      <div className={shared.sub} />
      <Button variant="primary" type="submit" wide disabled={busy}>{busy ? "Menyimpan…" : "Simpan biaya"}</Button>
    </form>
  );
}

/** Detail biaya dan pembatalan beralasan (biaya tidak pernah dihapus). */
export function ExpenseDetailDialog({ expense, canVoid, onClose, onChanged }: { expense: FinanceExpense | null; canVoid: boolean; onClose: () => void; onChanged: () => void }) {
  return (
    <Dialog open={expense !== null} onClose={onClose} title="Detail biaya">
      {expense ? <Detail expense={expense} canVoid={canVoid} onClose={onClose} onChanged={onChanged} /> : null}
    </Dialog>
  );
}

function Detail({ expense, canVoid, onClose, onChanged }: { expense: FinanceExpense; canVoid: boolean; onClose: () => void; onChanged: () => void }) {
  const toast = useToast();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const can = canVoid && expense.source === "manual" && !expense.voided;
  async function doVoid(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (reason.trim().length < 3) {
      setError("Alasan minimal 3 karakter.");
      return;
    }
    setBusy(true);
    try {
      await apiFetch(`/api/v1/finance/expenses/${encodeURIComponent(expense.id)}/void`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: reason.trim() }),
      });
      toast.show("Biaya dibatalkan.");
      onChanged();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal membatalkan.");
    } finally {
      setBusy(false);
    }
  }
  const sourceLabel = { manual: "Input manual", provider: "Penyedia", simulation: "Simulasi" }[expense.source];
  return (
    <>
      <dl className={shared.defs}>
        <dt>Jenis</dt><dd>{expense.category_label} · {expense.cost_class === "variable" ? "biaya variabel" : "beban operasional"}</dd>
        <dt>Tanggal</dt><dd>{expense.booked_on}</dd>
        <dt>Jumlah</dt><dd>{moneyText(expense.amount)}</dd>
        <dt>Sumber</dt><dd>{sourceLabel}{expense.created_by ? ` · ${expense.created_by}` : ""}</dd>
        <dt>Referensi</dt><dd>{expense.external_ref ?? expense.evidence_ref ?? "—"}</dd>
        {expense.order_ref ? (<><dt>Order</dt><dd>{expense.order_ref}</dd></>) : null}
        {expense.note ? (<><dt>Catatan</dt><dd>{expense.note}</dd></>) : null}
        {expense.voided ? (<><dt>Status</dt><dd>Dibatalkan · {expense.void_reason}</dd></>) : null}
      </dl>
      {can ? (
        <form onSubmit={doVoid} noValidate>
          <label className={shared.field}>
            <span className={shared.lbl}>Alasan pembatalan</span>
            <input type="text" maxLength={200} value={reason} onChange={(e) => { setReason(e.target.value); setError(null); }} aria-invalid={error ? true : undefined} />
            {error ? <span className={shared.err} role="alert">{error}</span> : null}
          </label>
          <Button tone="danger" type="submit" wide disabled={busy}>{busy ? "Membatalkan…" : "Batalkan biaya"}</Button>
        </form>
      ) : expense.source !== "manual" && !expense.voided ? (
        <Notice>Biaya dari {sourceLabel.toLowerCase()} tidak dibatalkan dari sini.</Notice>
      ) : null}
    </>
  );
}
