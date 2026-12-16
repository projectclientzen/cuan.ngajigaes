"use client";

import { useId, useState, type FormEvent } from "react";
import { Button, Dialog, Notice, useToast } from "@/components/ui";
import { rp } from "@/domain/format";
import type { FinanceCostRow } from "@/types/api";
import { ApiRequestError, apiFetch } from "../api";
import shared from "../shared.module.css";
import { moneyText } from "./format";

/** HPP berversi: versi baru berlaku sejak tanggal yang dipilih; versi lama tetap tercatat. Nol harus dikonfirmasi. */
export function CostDialog({ row, today, onClose, onSaved }: { row: FinanceCostRow | null; today: string; onClose: () => void; onSaved: () => void }) {
  return (
    <Dialog open={row !== null} onClose={onClose} title={row ? `HPP ${row.name}` : "HPP"}>
      {row ? <CostForm row={row} today={today} onClose={onClose} onSaved={onSaved} /> : null}
    </Dialog>
  );
}

function CostForm({ row, today, onClose, onSaved }: { row: FinanceCostRow; today: string; onClose: () => void; onSaved: () => void }) {
  const id = useId();
  const toast = useToast();
  const [cost, setCost] = useState(row.current ? row.current.unit_cost : "");
  const [date, setDate] = useState(today);
  const [zero, setZero] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const n = cost.trim() === "" ? NaN : Number(cost);
    const next: Record<string, string> = {};
    if (!Number.isInteger(n) || n < 0) next.cost = "Masukkan bilangan bulat rupiah, minimal 0.";
    else if (n === 0 && !zero) next.cost = "HPP Rp0 harus dikonfirmasi: centang kotak konfirmasi.";
    if (reason.trim().length < 3) next.reason = "Alasan minimal 3 karakter.";
    setErrors(next);
    setFormError(null);
    if (Object.keys(next).length) return;
    setBusy(true);
    try {
      await apiFetch("/api/v1/finance/costs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ product_id: row.product_id, unit_cost: n, effective_on: date, zero_confirmed: n === 0 && zero, reason: reason.trim() }),
      });
      toast.show(`HPP ${row.sku} diperbarui menjadi ${rp(n)}.`);
      onSaved();
      onClose();
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 409) setErrors({ date: "Sudah ada HPP dengan tanggal berlaku yang sama. Pilih tanggal lain." });
      else setFormError(err instanceof Error ? err.message : "Gagal menyimpan. Coba lagi.");
    } finally {
      setBusy(false);
    }
  }

  const bad = (k: string) => ({ "aria-invalid": errors[k] ? true : undefined, "aria-describedby": errors[k] ? `${id}-${k}` : undefined, className: errors[k] ? shared.invalid : undefined });
  const err = (k: string) => (errors[k] ? <span id={`${id}-${k}`} className={shared.err} role="alert">{errors[k]}</span> : null);
  return (
    <form onSubmit={submit} noValidate>
      {formError ? <Notice tone="red" live>{formError}</Notice> : null}
      <p className={shared.hint} style={{ marginTop: 0 }}>
        SKU {row.sku} · berlaku sekarang: {row.current ? `${moneyText(row.current.unit_cost)}${row.current.zero_confirmed ? " (nol dikonfirmasi)" : ""}` : "belum diisi"}
      </p>
      <label className={shared.field}>
        <span className={shared.lbl}>HPP per unit (Rp)</span>
        <input type="number" inputMode="numeric" min={0} step={1} value={cost} onChange={(e) => setCost(e.target.value)} required {...bad("cost")} />
        {err("cost")}
      </label>
      {cost.trim() === "0" ? (
        <label className={shared.field}>
          <input type="checkbox" checked={zero} onChange={(e) => setZero(e.target.checked)} /> <span className={shared.lbl} style={{ display: "inline" }}>Ya, HPP produk ini memang Rp0</span>
        </label>
      ) : null}
      <label className={shared.field}>
        <span className={shared.lbl}>Berlaku sejak</span>
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} required {...bad("date")} />
        <span className={shared.hint}>Order yang sudah punya snapshot HPP tidak berubah. Order tanpa snapshot memakai versi yang berlaku saat dibayar.</span>
        {err("date")}
      </label>
      <label className={shared.field}>
        <span className={shared.lbl}>Alasan</span>
        <input type="text" maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} required {...bad("reason")} />
        {err("reason")}
      </label>
      <div className={shared.sub} />
      <Button variant="primary" type="submit" wide disabled={busy}>{busy ? "Menyimpan…" : "Simpan HPP"}</Button>
    </form>
  );
}
