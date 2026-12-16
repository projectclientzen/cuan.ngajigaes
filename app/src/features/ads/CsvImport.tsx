"use client";

import { useId, useState, type ChangeEvent, type FormEvent } from "react";
import { Button, Dialog, Notice, Panel, Row, StatusBadge, useToast } from "@/components/ui";
import { fmtDate, num } from "@/domain/format";
import type { AdCsvImportRequestResult, AdCsvImportRow, AdCsvImportsResponse, CsvImportStatus } from "@/types/api";
import { apiFetch, useApi } from "../api";
import shared from "../shared.module.css";

const MAX_BYTES = 1_000_000;

const STATUS: Record<CsvImportStatus, { label: string; tone: "amber" | "green" | "gray" | "red" }> = {
  pending_approval: { label: "Menunggu persetujuan", tone: "amber" },
  active: { label: "Aktif", tone: "green" },
  superseded: { label: "Digantikan API", tone: "gray" },
  rejected: { label: "Ditolak", tone: "red" },
};

/**
 * Impor CSV cadangan Meta (PRD 18, H08). Dua langkah: pengaju mengunggah, pemilik menyetujui. Pemohon tidak bisa
 * menyetujui berkasnya sendiri (diperiksa server). Sebelum disetujui, angka laporan tidak berubah.
 */
export function CsvImportPanel({ className }: { className?: string }) {
  const { data: fresh, error, reload } = useApi<AdCsvImportsResponse>("/api/v1/ads/imports", { revalidateOn: ["ad", "source"] });
  // reload() mengosongkan data sesaat; data terakhir dipertahankan supaya dialog yang terbuka tidak ikut hilang.
  const [kept, setKept] = useState<AdCsvImportsResponse | null>(null);
  if (fresh && fresh !== kept) setKept(fresh);
  const data = fresh ?? kept;
  const [open, setOpen] = useState(false);
  const toast = useToast();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rowError, setRowError] = useState<string | null>(null);

  // Mode demo atau gagal memuat: panel tidak tampil (impor butuh basis data); galat lain tidak mengganggu halaman.
  if (error || !data) return null;

  async function approve(row: AdCsvImportRow) {
    if (busyId) return;
    setBusyId(row.id);
    setRowError(null);
    try {
      await apiFetch(`/api/v1/ads/imports/${encodeURIComponent(row.id)}/approve`, { method: "POST" });
      toast.show("Impor disetujui. Baris CSV kini dipakai sampai API Meta pulih.");
      reload();
    } catch (e) {
      setRowError(e instanceof Error ? e.message : "Gagal menyetujui. Coba lagi.");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <>
      <Panel
        title="Impor CSV cadangan"
        className={className}
        aria-label="Impor CSV cadangan"
        action={
          data.can_request ? (
            <Button size="small" onClick={() => setOpen(true)}>
              Impor CSV
            </Button>
          ) : undefined
        }
      >
        <Notice>
          Hanya untuk pemulihan saat API Meta bermasalah. Berkas diperiksa, lalu pemilik menyetujui dengan alasan tercatat. Setelah API pulih, angka dari Meta menggantikan baris yang sama dan total tidak dijumlahkan dua kali.
        </Notice>
        {rowError ? <Notice tone="red" live>{rowError}</Notice> : null}
        {data.imports.length === 0 ? (
          <p style={{ color: "var(--muted)", margin: 0, fontSize: 13 }}>Belum ada impor CSV.</p>
        ) : (
          data.imports.map((r) => {
            const st = STATUS[r.status];
            return (
              <Row
                key={r.id}
                label={r.file_name}
                sub={`${fmtDate(r.starts_on)} s.d. ${fmtDate(r.ends_on)} · ${num(r.rows)} baris · akun ${r.account_ext} · ${r.requested_by ?? "pengguna"} · ${r.reason}`}
                value={
                  <span style={{ display: "inline-flex", gap: 8, alignItems: "center", flexWrap: "wrap", justifyContent: "flex-end" }}>
                    <StatusBadge tone={st.tone}>{st.label}</StatusBadge>
                    {r.status === "pending_approval" && data.can_approve ? (
                      r.requested_by_me ? (
                        <small>Pemohon tidak boleh menyetujui sendiri</small>
                      ) : (
                        <Button size="small" variant="primary" disabled={busyId !== null} onClick={() => approve(r)}>
                          {busyId === r.id ? "Menyetujui…" : "Setujui"}
                        </Button>
                      )
                    ) : r.status === "active" && r.approved_by ? (
                      <small>Disetujui {r.approved_by}</small>
                    ) : null}
                  </span>
                }
              />
            );
          })
        )}
      </Panel>
      <Dialog open={open} onClose={() => setOpen(false)} title="Impor CSV cadangan">
        {open ? <ImportForm accounts={data.accounts} onClose={() => setOpen(false)} onDone={reload} /> : null}
      </Dialog>
    </>
  );
}

function ImportForm({ accounts, onClose, onDone }: { accounts: AdCsvImportsResponse["accounts"]; onClose: () => void; onDone: () => void }) {
  const id = useId();
  const [account, setAccount] = useState(accounts[0]?.account_ext ?? "");
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [result, setResult] = useState<AdCsvImportRequestResult | null>(null);

  async function pick(e: ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    setErrors([]);
    if (!f) return setFile(null);
    if (f.size > MAX_BYTES) {
      setFile(null);
      return setErrors(["Berkas melebihi 1 MB."]);
    }
    setFile({ name: f.name, text: await f.text() });
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const problems: string[] = [];
    if (!account) problems.push("Pilih akun iklan.");
    if (!file) problems.push("Pilih berkas CSV.");
    if (reason.trim().length < 3) problems.push("Alasan minimal 3 karakter.");
    if (problems.length) return setErrors(problems);
    setBusy(true);
    setErrors([]);
    try {
      const r = await apiFetch<AdCsvImportRequestResult>("/api/v1/ads/imports", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ account_ext: account, csv: file!.text, reason: reason.trim(), file_name: file!.name }),
      });
      setResult(r);
      onDone();
    } catch (err) {
      setErrors([err instanceof Error ? err.message : "Gagal mengajukan impor. Coba lagi."]);
    } finally {
      setBusy(false);
    }
  }

  if (result) {
    return (
      <div>
        <Notice tone="info" live>
          {result.replay ? "Berkas yang sama sudah pernah diajukan. " : ""}
          {`${num(result.rows)} baris untuk ${fmtDate(result.range.from)} s.d. ${fmtDate(result.range.to)} menunggu persetujuan pemilik. Angka laporan belum berubah.`}
        </Notice>
        <div className={shared.sub} />
        <Button variant="primary" wide onClick={onClose}>
          Selesai
        </Button>
      </div>
    );
  }

  return (
    <form onSubmit={submit} noValidate>
      {errors.length > 0 ? (
        <Notice tone="red" live>
          {errors.join(" ")}
        </Notice>
      ) : null}
      <label className={shared.field}>
        <span className={shared.lbl}>Akun iklan</span>
        <select value={account} onChange={(e) => setAccount(e.target.value)}>
          {accounts.map((a) => (
            <option key={a.account_ext} value={a.account_ext}>{`${a.name} (${a.account_ext}, ${a.currency})`}</option>
          ))}
        </select>
      </label>
      <label className={shared.field}>
        <span className={shared.lbl}>Berkas CSV dari Ads Manager</span>
        <input type="file" accept=".csv,text/csv" onChange={pick} aria-describedby={`${id}-h`} />
        <span id={`${id}-h`} className={shared.hint}>
          Wajib ada kolom Ad ID, Day dan Amount spent. Iklan dicocokkan lewat ID, tidak lewat nama. Maksimal 1 MB.
        </span>
      </label>
      <label className={shared.field}>
        <span className={shared.lbl}>Alasan impor</span>
        <input type="text" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Mis. API Meta gagal sejak 14 Des, token dicabut" />
      </label>
      <div className={shared.sub} />
      <Button variant="primary" type="submit" wide disabled={busy}>
        {busy ? "Memeriksa berkas…" : "Ajukan untuk disetujui"}
      </Button>
    </form>
  );
}
