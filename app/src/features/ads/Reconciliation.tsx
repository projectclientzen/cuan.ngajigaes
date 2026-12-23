"use client";

import { useId, useState, type ChangeEvent, type FormEvent } from "react";
import { Button, Dialog, Notice, Panel, Row, StatusBadge, useToast } from "@/components/ui";
import { fmtDate, fmtTime, num, rp } from "@/domain/format";
import type { FullReportInfo, ReconCreateRequest, ReconListResponse, ReconRowDto, ReconStatus, ReconSummary } from "@/types/api";
import { apiFetch, useApi } from "../api";
import shared from "../shared.module.css";

const MAX_BYTES = 1_000_000;

const STATUS: Record<"none" | ReconStatus, { label: string; tone: "amber" | "green" | "gray" | "red" }> = {
  none: { label: "Belum dibuat", tone: "gray" },
  pending_review: { label: "Menunggu tinjauan", tone: "amber" },
  matched: { label: "Cocok", tone: "green" },
  mismatch: { label: "Selisih", tone: "red" },
};

export const FULL_REPORT_REASON: Record<string, string> = {
  RECON_NONE: "Rekonsiliasi 7 hari dengan Ads Manager belum dibuat",
  RECON_PENDING: "Rekonsiliasi menunggu tinjauan",
  RECON_MISMATCH: "Rekonsiliasi terakhir masih selisih",
  RECON_STALE: "Rekonsiliasi cocok terakhir sudah lebih dari 14 hari",
  RECON_DATA_CHANGED: "Angka aplikasi berubah sejak dicocokkan",
  DAILY_INCOMPLETE: "Biaya harian belum lengkap",
  META_STALE: "Sinkron Meta tertunda",
  META_PARTIAL: "Hasil sinkron parsial",
  META_ACCESS_ERROR: "Akses Meta gagal",
  META_NOT_SYNCED: "Belum ada sinkron lengkap",
  META_NOT_CONFIGURED: "Akun iklan belum dipasang",
  META_ACCOUNT_INCOMPARABLE: "Akun beda mata uang atau batas hari",
};

/**
 * Dua baris status untuk panel sinkron: rekonsiliasi terakhir dan label "laporan lengkap".
 * Label hanya hijau bila rekonsiliasi 7 hari tutup cocok (A1); selain itu ditahan dengan alasan yang terbaca.
 */
export function ReconStatusRows({ reconciliation, fullReport }: { reconciliation: ReconSummary | null | undefined; fullReport: FullReportInfo | null | undefined }) {
  if (!reconciliation || !fullReport) return null;
  const st = STATUS[reconciliation.status];
  const range = reconciliation.from && reconciliation.to ? `${fmtDate(reconciliation.from)} s.d. ${fmtDate(reconciliation.to)}` : "Belum ada perbandingan dengan Ads Manager";
  return (
    <>
      <Row
        label="Rekonsiliasi 7 hari"
        sub={`${range}${reconciliation.status === "mismatch" || reconciliation.discrepancy_count > 0 ? ` · ${num(reconciliation.discrepancy_count)} selisih` : ""}`}
        value={<StatusBadge tone={st.tone}>{st.label}</StatusBadge>}
      />
      <Row
        label="Laporan lengkap"
        sub={fullReport.ready ? "Biaya harian lengkap dan cocok dengan Ads Manager" : fullReport.reasons.map((r) => FULL_REPORT_REASON[r] ?? r).join("; ")}
        value={<StatusBadge tone={fullReport.ready ? "green" : "amber"}>{fullReport.ready ? "Laporan lengkap" : "Ditahan"}</StatusBadge>}
      />
    </>
  );
}

/** Rekonsiliasi Meta 7 hari tutup (H02, U25). Angka Ads Manager diketik manusia; aplikasi membandingkan, tinjauan memutuskan. */
export function ReconciliationPanel({ className }: { className?: string }) {
  const { data: fresh, error, reload } = useApi<ReconListResponse>("/api/v1/ads/reconciliations", { revalidateOn: ["ad", "source"] });
  const [kept, setKept] = useState<ReconListResponse | null>(null);
  if (fresh && fresh !== kept) setKept(fresh);
  const data = fresh ?? kept;
  const [createOpen, setCreateOpen] = useState(false);
  const [reviewing, setReviewing] = useState<ReconRowDto | null>(null);
  const toast = useToast();
  if (error || !data) return null;

  return (
    <>
      <Panel
        title="Rekonsiliasi 7 hari dengan Ads Manager"
        className={className}
        aria-label="Rekonsiliasi Meta 7 hari"
        action={
          data.can_create ? (
            <Button size="small" onClick={() => setCreateOpen(true)}>
              Buat perbandingan
            </Button>
          ) : undefined
        }
      >
        <Notice>
          Ketik angka 7 hari tutup dari Ads Manager (akun, zona waktu dan mata uang sama). Belanja harus sama persis dengan yang tersimpan di sini; selisih yang belum selesai menahan label laporan lengkap.{" "}
          {data.sole_reviewer
            ? "Anda satu-satunya peninjau aktif: tinjauan atas buatan sendiri boleh, dengan kode authenticator, dan dicatat sebagai tinjau sendiri. Begitu ada pengguna keuangan kedua, pembuat tidak bisa menyatakan cocok sendiri."
            : "Pembuat tidak bisa menyatakan cocok sendiri."}
        </Notice>
        {data.reconciliations.length === 0 ? (
          <p style={{ color: "var(--muted)", margin: 0, fontSize: 13 }}>Belum ada rekonsiliasi.</p>
        ) : (
          data.reconciliations.slice(0, 6).map((r) => <ReconRow key={r.id} r={r} canReview={data.can_review} onReview={() => setReviewing(r)} />)
        )}
      </Panel>
      <Dialog open={createOpen} onClose={() => setCreateOpen(false)} title="Buat perbandingan 7 hari" size="lg" fullOnMobile>
        {createOpen ? <CreateForm data={data} onClose={() => setCreateOpen(false)} onDone={reload} /> : null}
      </Dialog>
      <Dialog open={reviewing !== null} onClose={() => setReviewing(null)} title="Tinjau rekonsiliasi">
        {reviewing ? (
          <ReviewForm
            row={reviewing}
            onClose={() => setReviewing(null)}
            onDone={() => {
              toast.show("Tinjauan tersimpan.");
              reload();
            }}
          />
        ) : null}
      </Dialog>
    </>
  );
}

function ReconRow({ r, canReview, onReview }: { r: ReconRowDto; canReview: boolean; onReview: () => void }) {
  const st = STATUS[r.status];
  return (
    <>
      <Row
        label={`${fmtDate(r.from)} s.d. ${fmtDate(r.to)}`}
        sub={`${r.account_name} · Ads Manager ${rp(Number(r.expected.spend))} · aplikasi ${rp(Number(r.actual.spend))} · ${r.discrepancy_count === 0 ? "tanpa selisih" : `${num(r.discrepancy_count)} selisih`} · dibuat ${r.created_by ?? "pengguna"} ${fmtTime(r.created_at)} WIB${
          r.reviewed_by ? ` · ditinjau ${r.reviewed_by}${r.self_reviewed ? " (tinjau sendiri)" : ""}` : ""
        }${r.evidence_ref ? ` · bukti ${r.evidence_ref}` : ""}${r.status === "pending_review" && !r.current ? " · angka aplikasi berubah, buat ulang" : ""}`}
        value={
          <span style={{ display: "inline-flex", gap: 8, alignItems: "center", flexWrap: "wrap", justifyContent: "flex-end" }}>
            <StatusBadge tone={st.tone}>{st.label}</StatusBadge>
            {r.status === "pending_review" && canReview ? (
              <Button size="small" variant="primary" onClick={onReview}>
                Tinjau
              </Button>
            ) : null}
          </span>
        }
      />
      {r.discrepancies.length > 0 ? (
        <details style={{ margin: "0 0 10px", fontSize: 13 }}>
          <summary style={{ cursor: "pointer", fontWeight: 600 }}>{`Lihat ${num(Math.min(r.discrepancies.length, r.discrepancy_count))} dari ${num(r.discrepancy_count)} selisih`}</summary>
          <table style={{ width: "100%", borderCollapse: "collapse", marginTop: 8 }}>
            <caption style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)" }}>{`Selisih rekonsiliasi ${r.from} s.d. ${r.to}`}</caption>
            <thead>
              <tr style={{ textAlign: "left", color: "var(--muted)" }}>
                <th scope="col">Baris</th>
                <th scope="col">Kolom</th>
                <th scope="col">Ads Manager</th>
                <th scope="col">Aplikasi</th>
                <th scope="col">Selisih</th>
              </tr>
            </thead>
            <tbody>
              {r.discrepancies.slice(0, 50).map((l, i) => (
                <tr key={`${l.key}-${l.field}-${i}`}>
                  <td>{l.kind === "total" ? "Seluruh akun" : l.key.replace("|", " · ")}</td>
                  <td>{l.field === "spend" ? "Belanja" : l.field === "impressions" ? "Impresi" : "Klik tautan"}</td>
                  <td>{l.expected ?? "tidak ada"}</td>
                  <td>{l.actual ?? "tidak ada"}</td>
                  <td>{l.diff ?? "tidak bisa dihitung"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      ) : null}
    </>
  );
}

function CreateForm({ data, onClose, onDone }: { data: ReconListResponse; onClose: () => void; onDone: () => void }) {
  const id = useId();
  const [account, setAccount] = useState(data.accounts[0]?.account_ext ?? "");
  const [from, setFrom] = useState(data.default_range.from);
  const [to, setTo] = useState(data.default_range.to);
  const [spend, setSpend] = useState("");
  const [impr, setImpr] = useState("");
  const [clicks, setClicks] = useState("");
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [result, setResult] = useState<ReconRowDto | null>(null);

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
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) problems.push("Isi tanggal awal dan akhir.");
    if (!/^\d{1,16}(\.\d{1,4})?$/.test(spend.trim())) problems.push("Belanja: angka tanpa titik ribuan, desimal pakai titik.");
    if (!/^\d+$/.test(impr.trim())) problems.push("Impresi: bilangan bulat.");
    if (!/^\d+$/.test(clicks.trim())) problems.push("Klik tautan: bilangan bulat.");
    if (problems.length) return setErrors(problems);
    setBusy(true);
    setErrors([]);
    const payload: ReconCreateRequest = {
      account_ext: account,
      from,
      to,
      expected_spend: spend.trim(),
      expected_impressions: Number(impr.trim()),
      expected_link_clicks: Number(clicks.trim()),
      ...(file ? { csv: file.text, file_name: file.name } : {}),
    };
    try {
      const r = await apiFetch<{ reconciliation: ReconRowDto }>("/api/v1/ads/reconciliations", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      setResult(r.reconciliation);
      onDone();
    } catch (err) {
      setErrors([err instanceof Error ? err.message : "Gagal membuat perbandingan. Coba lagi."]);
    } finally {
      setBusy(false);
    }
  }

  if (result) {
    return (
      <div>
        <Notice tone={result.discrepancy_count === 0 ? "info" : "amber"} live>
          {result.discrepancy_count === 0
            ? result.self_review_allowed
              ? "Angka cocok. Buka Tinjau, isi bukti dan kode authenticator untuk menyatakan cocok."
              : "Angka cocok. Minta pengguna lain meninjau dengan bukti untuk menyatakan cocok."
            : `${num(result.discrepancy_count)} selisih ditemukan. Selisih yang belum selesai tidak bisa dinyatakan cocok; periksa baris selisih di daftar.`}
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
        <select value={account} onChange={(e) => setAccount(e.target.value)} aria-label="Akun iklan">
          {data.accounts.map((a) => (
            <option key={a.account_ext} value={a.account_ext}>{`${a.name} (${a.account_ext}, ${a.currency})`}</option>
          ))}
        </select>
      </label>
      <label className={shared.field}>
        <span className={shared.lbl}>Hari tutup pertama</span>
        <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="Tanggal awal" />
      </label>
      <label className={shared.field}>
        <span className={shared.lbl}>Hari tutup terakhir (7 hari, sebelum hari ini)</span>
        <input type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label="Tanggal akhir" />
      </label>
      <label className={shared.field}>
        <span className={shared.lbl}>Belanja di Ads Manager (IDR)</span>
        <input type="text" inputMode="decimal" value={spend} onChange={(e) => setSpend(e.target.value)} placeholder="Mis. 3150000" aria-label="Belanja Ads Manager" />
      </label>
      <label className={shared.field}>
        <span className={shared.lbl}>Impresi di Ads Manager</span>
        <input type="text" inputMode="numeric" value={impr} onChange={(e) => setImpr(e.target.value)} aria-label="Impresi Ads Manager" />
      </label>
      <label className={shared.field}>
        <span className={shared.lbl}>Klik tautan di Ads Manager</span>
        <input type="text" inputMode="numeric" value={clicks} onChange={(e) => setClicks(e.target.value)} aria-label="Klik tautan Ads Manager" />
      </label>
      <label className={shared.field}>
        <span className={shared.lbl}>Ekspor CSV per iklan per hari (opsional)</span>
        <input type="file" accept=".csv,text/csv" onChange={pick} aria-describedby={`${id}-h`} />
        <span id={`${id}-h`} className={shared.hint}>
          Kolom Ad ID, Day, Amount spent; Impressions dan Link clicks bila ada. Jumlahnya harus sama dengan angka total di atas. Selisih ditampilkan per iklan per hari.
        </span>
      </label>
      <div className={shared.sub} />
      <Button variant="primary" type="submit" wide disabled={busy}>
        {busy ? "Membandingkan…" : "Bandingkan dengan angka aplikasi"}
      </Button>
    </form>
  );
}

function ReviewForm({ row, onClose, onDone }: { row: ReconRowDto; onClose: () => void; onDone: () => void }) {
  const [decision, setDecision] = useState<"matched" | "mismatch">(row.discrepancy_count === 0 && (!row.created_by_me || row.self_review_allowed) ? "matched" : "mismatch");
  const [code, setCode] = useState("");
  const [evidence, setEvidence] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const matchedBlocked = row.discrepancy_count > 0 ? `Masih ada ${num(row.discrepancy_count)} selisih.` : row.created_by_me && !row.self_review_allowed ? "Pembuat tidak boleh menyatakan cocok sendiri." : !row.current ? "Angka aplikasi berubah sejak dibandingkan." : null;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (evidence.trim().length < 3) return setError("Isi referensi bukti (nama berkas atau nomor tiket, tanpa token atau sandi).");
    const selfReview = decision === "matched" && row.self_review_allowed === true;
    if (selfReview && code.trim().length < 6) return setError("Masukkan kode authenticator.");
    setBusy(true);
    setError(null);
    try {
      await apiFetch(`/api/v1/ads/reconciliations/${encodeURIComponent(row.id)}/review`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision, evidence_ref: evidence.trim(), ...(note.trim() ? { note: note.trim() } : {}), ...(selfReview ? { mfa_code: code.trim() } : {}) }),
      });
      onDone();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal menyimpan tinjauan. Coba lagi.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} noValidate>
      <p style={{ margin: "0 0 12px", fontSize: 13.5 }}>{`${fmtDate(row.from)} s.d. ${fmtDate(row.to)} · ${row.account_name} · ${row.discrepancy_count === 0 ? "tanpa selisih" : `${num(row.discrepancy_count)} selisih`}`}</p>
      {error ? (
        <Notice tone="red" live>
          {error}
        </Notice>
      ) : null}
      <fieldset className={shared.fieldset}>
        <legend>Keputusan</legend>
        <div className={shared.radios} style={{ gridTemplateColumns: "repeat(2,minmax(0,1fr))" }}>
          <label className={shared.radio}>
            <input type="radio" name="decision" value="matched" checked={decision === "matched"} disabled={matchedBlocked !== null} onChange={() => setDecision("matched")} />
            Cocok
          </label>
          <label className={shared.radio}>
            <input type="radio" name="decision" value="mismatch" checked={decision === "mismatch"} onChange={() => setDecision("mismatch")} />
            Selisih
          </label>
        </div>
        {matchedBlocked ? <span className={shared.hint}>{`Cocok tidak tersedia: ${matchedBlocked}`}</span> : null}
      </fieldset>
      <label className={shared.field}>
        <span className={shared.lbl}>Referensi bukti</span>
        <input type="text" maxLength={200} value={evidence} onChange={(e) => setEvidence(e.target.value)} placeholder="Mis. ekspor-ads-manager-8-14des.csv atau TIKET-1204" aria-label="Referensi bukti" />
        <span className={shared.hint}>Nama berkas, hash atau nomor tiket. Jangan tulis token, sandi atau isi data.</span>
      </label>
      <label className={shared.field}>
        <span className={shared.lbl}>Catatan (opsional)</span>
        <textarea maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      {decision === "matched" && row.self_review_allowed ? (
        <label className={shared.field}>
          <span className={shared.lbl}>Kode authenticator</span>
          <input type="text" inputMode="numeric" autoComplete="one-time-code" maxLength={32} value={code} onChange={(e) => setCode(e.target.value)} aria-label="Kode authenticator" />
          <span className={shared.hint}>Anda meninjau buatan sendiri karena tidak ada peninjau lain. Ini dicatat di audit sebagai tinjau sendiri.</span>
        </label>
      ) : null}
      <div className={shared.sub} />
      <Button variant="primary" type="submit" wide disabled={busy}>
        {busy ? "Menyimpan…" : "Simpan tinjauan"}
      </Button>
    </form>
  );
}
