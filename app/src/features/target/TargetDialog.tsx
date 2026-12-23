"use client";

import { useId, useMemo, useState, type FormEvent } from "react";
import { Button, Dialog, Notice, Row, useToast } from "@/components/ui";
import { pct, rp } from "@/domain/format";
import { computeTarget, WEIGHT_TOTAL } from "@/domain/target";
import type { TargetBasis, TargetDetail, TargetResponse } from "@/types/api";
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
  const [spend, setSpend] = useState(target.spend_limit == null ? "" : String(Number(target.spend_limit)));
  const [basis, setBasis] = useState<TargetBasis>(target.basis);
  // Bobot harian dalam persen (dua desimal). Kosong = merata.
  const [weights, setWeights] = useState<string[] | null>(target.day_weights ? target.day_weights.map((w) => (w / 100).toFixed(2)) : null);
  const [revision, setRevision] = useState(target.revision);
  const [busy, setBusy] = useState(false);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);

  const bp = useMemo(() => (weights ? weights.map((w) => Math.round(Number(w.replace(",", ".")) * 100)) : null), [weights]);
  const weightSum = bp ? bp.reduce((a, b) => a + (Number.isFinite(b) ? b : 0), 0) : WEIGHT_TOTAL;
  const weightsOk = !bp || (weightSum === WEIGHT_TOTAL && bp.every((x) => Number.isInteger(x) && x >= 0));
  const spendValue = spend.trim() === "" ? null : Number(spend);
  const spendOk = spendValue === null || (Number.isInteger(spendValue) && spendValue >= 0);
  const value = goal.trim() === "" ? NaN : Number(goal);
  const valid = Number.isInteger(value) && value >= MIN_GOAL;
  // Realisasi di respons mengikuti dasar yang TERSIMPAN; setelah dasar diganti angkanya baru ada sesudah disimpan.
  // Perpindahan antara omzet dan penjualan bersih tetap dipratinjau (selisihnya hanya refund).
  const comparable = (basis === "gross_profit") === (target.basis === "gross_profit");
  const actual = comparable && target.actual !== null ? Number(target.actual) : null;
  const calc = useMemo(
    () =>
      valid && actual !== null
        ? computeTarget({ goal: value, actual, orders: target.orders, daysInMonth: target.days_in_month, daysClosed: target.days_closed, weights: weightsOk ? bp : null })
        : null,
    [valid, value, actual, target.orders, target.days_in_month, target.days_closed, weightsOk, bp],
  );

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid) {
      setFieldError(Number.isFinite(value) && Number.isInteger(value) ? `Target minimal ${rp(MIN_GOAL)}.` : "Masukkan bilangan bulat rupiah, minimal Rp100.000.");
      return;
    }
    if (!spendOk) {
      setFieldError("Pagu iklan harus bilangan bulat rupiah, minimal 0.");
      return;
    }
    if (!weightsOk) {
      setFieldError(`Bobot harian harus berjumlah tepat 100% (sekarang ${(weightSum / 100).toFixed(2)}%).`);
      return;
    }
    setBusy(true);
    try {
      const payload = { goal: value, revision, reason: reason.trim() || undefined, spend_limit: spendValue, basis, day_weights: bp };
      // Bulan tanpa rencana dibuat lewat POST (revisi 0 → 1); selain itu PUT dengan revisi yang dilihat.
      await apiFetch<TargetResponse>(target.configured === false ? "/api/v1/targets" : `/api/v1/targets/${target.month}`, {
        method: target.configured === false ? "POST" : "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(target.configured === false ? { month: target.month, ...payload } : payload),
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
        <span className={shared.lbl}>{basis === "gross_profit" ? "Target gross profit (Rp)" : "Target omzet lunas (Rp)"}</span>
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
        <Row label="Realisasi" value={actual !== null ? rp(actual) : comparable ? "Belum tersedia" : "Dihitung setelah disimpan"} />
        <Row label="Pencapaian" value={calc?.pct != null ? pct(calc.pct) : "—"} />
        <Row
          label="Perlu per hari"
          sub={calc ? `${calc.daysLeft} hari tersisa` : undefined}
          value={calc ? (calc.dailyNeed === null ? "—" : rp(calc.dailyNeed)) : "—"}
        />
      </div>
      <fieldset className={shared.fieldset} style={{ marginTop: 16 }}>
        <legend>Dasar pengukuran</legend>
        <div className={shared.radios} style={{ gridTemplateColumns: "repeat(3,minmax(0,1fr))" }}>
          <label className={shared.radio}>
            <input type="radio" name={`${id}-basis`} checked={basis === "paid_revenue"} onChange={() => setBasis("paid_revenue")} />
            Omzet lunas
          </label>
          <label className={shared.radio}>
            <input type="radio" name={`${id}-basis`} checked={basis === "net_sales"} onChange={() => setBasis("net_sales")} />
            Penjualan bersih
          </label>
          <label className={shared.radio}>
            <input type="radio" name={`${id}-basis`} checked={basis === "gross_profit"} onChange={() => setBasis("gross_profit")} />
            Gross profit
          </label>
        </div>
        <span className={shared.hint}>Penjualan bersih mengurangi refund pada tanggal konfirmasinya. Gross profit = omzet lunas − belanja iklan Meta.</span>
      </fieldset>
      <label className={shared.field}>
        <span className={shared.lbl}>Pagu iklan bulanan (Rp, opsional)</span>
        <input type="number" inputMode="numeric" min={0} step={1} value={spend} onChange={(e) => setSpend(e.target.value)} />
      </label>
      <fieldset className={shared.fieldset} style={{ marginTop: 16 }}>
        <legend>Bobot harian</legend>
        {weights === null ? (
          <>
            <span className={shared.hint} style={{ marginTop: 0 }}>Bawaan: target dibagi merata setiap hari.</span>
            <Button size="small" onClick={() => setWeights(Array.from({ length: target.days_in_month }, () => (100 / target.days_in_month).toFixed(2)))}>
              Atur bobot per hari
            </Button>
          </>
        ) : (
          <>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(86px,1fr))", gap: 8 }}>
              {weights.map((w, i) => (
                <label key={i} style={{ fontSize: 12 }}>
                  Hari {i + 1}
                  <input
                    type="number"
                    inputMode="decimal"
                    step="0.01"
                    min={0}
                    value={w}
                    aria-label={`Bobot hari ke-${i + 1} (%)`}
                    onChange={(e) => setWeights(weights.map((x, j) => (j === i ? e.target.value : x)))}
                  />
                </label>
              ))}
            </div>
            <span className={shared.hint} role="status" style={weightsOk ? undefined : { color: "#aa4130" }}>
              Total {(weightSum / 100).toFixed(2)}% {weightsOk ? "· sesuai 100%" : "· harus tepat 100%"}
            </span>
            <Button size="small" onClick={() => setWeights(null)}>Kembali ke merata</Button>
          </>
        )}
      </fieldset>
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
