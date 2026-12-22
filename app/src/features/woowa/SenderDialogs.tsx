"use client";

import { useId, useState, type FormEvent } from "react";
import { Button, Dialog, Notice, useToast } from "@/components/ui";
import { MutationError, mutate } from "@/features/crm/mutate";
import styles from "./woowa.module.css";

/** Henti darurat seluruh pengirim. Tidak menuntut MFA (menurunkan risiko) dan tersedia untuk petugas berwenang. */
export function EmergencyStopDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  return (
    <Dialog open={open} onClose={onClose} title="Henti darurat pengiriman">
      <StopForm onClose={onClose} onDone={onDone} />
    </Dialog>
  );
}

function StopForm({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const id = useId();
  const toast = useToast();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (reason.trim().length < 3) return setErr("Isi alasan henti darurat.");
    setBusy(true);
    setErr(null);
    try {
      await mutate("/api/v1/woowa/emergency-stop", "POST", { reason: reason.trim() });
      toast.show("Pengiriman dihentikan");
      onDone();
      onClose();
    } catch (e2) {
      setErr(e2 instanceof MutationError ? e2.message : "Gagal menghentikan. Periksa status lalu coba lagi.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit} noValidate>
      <Notice tone="amber">Semua pesan dari semua kampanye dan alur ditahan sampai pemilik memulihkan pengiriman. Pesan yang sudah keluar tidak ditarik.</Notice>
      <label className={styles.field} htmlFor={`${id}-r`}>
        Alasan
        <textarea id={`${id}-r`} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} aria-invalid={!!err} />
        {err ? <span className={styles.err} role="alert">{err}</span> : null}
      </label>
      <div className={styles.actions}>
        <Button onClick={onClose} disabled={busy}>Batal</Button>
        <Button type="submit" variant="primary" tone="danger" disabled={busy}>{busy ? "Menghentikan…" : "Hentikan semua pengiriman"}</Button>
      </div>
    </form>
  );
}

/** Prosedur pemulihan: konfirmasi sadar. Pesan yang belum diketahui hasilnya menahan, kecuali pemilik memilih menandainya. */
export function RecoverDialog({ open, onClose, onDone, unresolved }: { open: boolean; onClose: () => void; onDone: () => void; unresolved: number }) {
  return (
    <Dialog open={open} onClose={onClose} title="Pulihkan pengiriman" size="lg">
      <RecoverForm onClose={onClose} onDone={onDone} unresolved={unresolved} />
    </Dialog>
  );
}

function RecoverForm({ onClose, onDone, unresolved }: { onClose: () => void; onDone: () => void; unresolved: number }) {
  const id = useId();
  const toast = useToast();
  const [reason, setReason] = useState("");
  const [c1, setC1] = useState(false);
  const [c2, setC2] = useState(false);
  const [c3, setC3] = useState(false);
  const [leave, setLeave] = useState(false);
  const [stale, setStale] = useState<string | null>(null);
  const [sendOld, setSendOld] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (reason.trim().length < 3) return setErr("Isi alasan pemulihan.");
    if (!(c1 && c2 && (c3 || leave))) return setErr("Centang ketiga konfirmasi setelah Anda memeriksanya.");
    setBusy(true);
    setErr(null);
    try {
      await mutate("/api/v1/woowa/recover", "POST", { reason: reason.trim(), confirm_payments: true, confirm_optouts: true, confirm_sent: c3, accept_unknown: leave, ...(stale ? { stale_queue: sendOld ? "send" : "simulate" } : {}) });
      toast.show("Pengiriman dibuka kembali");
      onDone();
      onClose();
    } catch (e2) {
      if (e2 instanceof MutationError && e2.code === "STALE_QUEUE") return setStale(e2.message);
      setErr(e2 instanceof MutationError ? e2.message : "Gagal memulihkan. Coba lagi.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit} noValidate>
      {unresolved > 0 ? <Notice tone="red" live>{`Masih ada ${unresolved} pesan yang hasilnya belum diketahui. Putuskan di panel "Pesan belum pasti", atau pilih melanjutkan dengan menandainya tidak pasti.`}</Notice> : <Notice>Pesan yang masih antre tetap diperiksa ulang satu per satu: pembayaran, opt-out dan batas frekuensi berlaku lagi.</Notice>}
      <div className={styles.checks} role="group" aria-label="Konfirmasi pemulihan">
        <label><input type="checkbox" checked={c1} onChange={(e) => setC1(e.target.checked)} /> Status pembayaran order terkait sudah diverifikasi.</label>
        <label><input type="checkbox" checked={c2} onChange={(e) => setC2(e.target.checked)} /> Permintaan berhenti (STOP) dan opt-out sudah diverifikasi.</label>
        <label><input type="checkbox" checked={c3} onChange={(e) => setC3(e.target.checked)} /> Pesan yang sudah terkirim sudah direkonsiliasi, tidak ada yang belum diketahui.</label>
        {unresolved > 0 ? <label><input type="checkbox" checked={leave} onChange={(e) => setLeave(e.target.checked)} /> {`Lanjut, biarkan ${unresolved} pesan ditandai tidak pasti (tidak dikirim ulang).`}</label> : null}
      </div>
      <label className={styles.field} htmlFor={`${id}-r`}>
        Alasan
        <textarea id={`${id}-r`} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
      </label>
      {stale ? (
        <>
          <Notice tone="red" live>{`${stale} Tanpa centang: pesan alur kembali ke simulasi dan pesan broadcast dibatalkan.`}</Notice>
          <div className={styles.checks}>
            <label><input type="checkbox" checked={sendOld} onChange={(e) => setSendOld(e.target.checked)} /> Kirim antrean lama ke pelanggan.</label>
          </div>
        </>
      ) : null}
      {err ? <span className={styles.err} role="alert">{err}</span> : null}
      <div className={styles.actions}>
        <Button onClick={onClose} disabled={busy}>Batal</Button>
        <Button type="submit" variant="primary" disabled={busy}>{busy ? "Memulihkan…" : "Buka kembali pengiriman"}</Button>
      </div>
    </form>
  );
}
