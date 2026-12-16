"use client";

import { ArrowLeft, OctagonAlert, Pause, Play, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { PageHeader } from "@/components/PageHeader";
import { Button, Dialog, Notice, Panel, Skeleton, StatusBadge, useToast } from "@/components/ui";
import { fmtDateTime, num } from "@/domain/format";
import { useApi } from "@/features/api";
import { MutationError, mutate } from "@/features/crm/mutate";
import { LoadError } from "@/features/ui";
import { BroadcastForm, type FormValues } from "@/features/woowa/BroadcastForm";
import { broadcastTone, fromWibInput, messageTone, modeTone, REASON_ORDER, toWibInput } from "@/features/woowa/labels";
import { EmergencyStopDialog, RecoverDialog } from "@/features/woowa/SenderDialogs";
import styles from "@/features/woowa/woowa.module.css";
import type { BroadcastDetail, BroadcastDto, BroadcastOptions, MessageList, MessageStatus, PreviewResult } from "@/types/woowa";

const STEPS = [
  { id: "segmen", label: "Segmen" },
  { id: "pesan", label: "Pesan" },
  { id: "tinjau", label: "Tinjau" },
  { id: "persetujuan", label: "Persetujuan" },
  { id: "jadwal", label: "Jadwal" },
  { id: "hasil", label: "Hasil" },
] as const;

const STARTED = ["scheduled", "running", "paused", "completed", "cancelled"];

function currentStep(b: BroadcastDto, previewed: boolean): number {
  if (STARTED.includes(b.status)) return 6;
  if (b.status === "approved") return 5;
  return previewed || b.audience_counts ? 3 : 1;
}

export function BroadcastDetailView({ id, canWrite, canApprove, canControl, canDemo }: { id: string; canWrite: boolean; canApprove: boolean; canControl: boolean; canDemo: boolean }) {
  const detail = useApi<BroadcastDetail>(`/api/v1/broadcasts/${id}`, { revalidateOn: ["contact"] });
  const opts = useApi<BroadcastOptions>("/api/v1/broadcasts/options");
  const toast = useToast();
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [stop, setStop] = useState(false);
  const [recover, setRecover] = useState(false);
  const [at, setAt] = useState("");

  async function act<T>(key: string, url: string, method: "POST" | "PATCH", body: unknown, ok: string): Promise<T | null> {
    setBusy(key);
    setErr(null);
    try {
      const r = await mutate<T>(url, method, body);
      toast.show(ok);
      detail.reload();
      return r;
    } catch (e) {
      setErr(e instanceof MutationError ? e.message : "Gagal. Periksa hasilnya sebelum mengulang.");
      if (e instanceof MutationError && e.kind === "conflict") detail.reload();
      return null;
    } finally {
      setBusy(null);
    }
  }

  if (detail.error) return <LoadError error={detail.error} onRetry={detail.reload} what="broadcast" />;
  if (!detail.data) return <Panel pad aria-label="Memuat broadcast"><Skeleton width="50%" height={20} /></Panel>;

  const d = detail.data;
  const b = d.broadcast;
  const editable = b.status === "draft" || b.status === "approved";
  const started = STARTED.includes(b.status);
  const counts = preview?.counts ?? d.audience.counts;
  const labels = preview?.labels ?? d.audience.labels;
  const samples = preview?.samples ?? d.audience.samples;
  const step = currentStep(b, !!preview);
  const halted = d.sender.halted;
  // Jam acuan adalah jam server (virtual di demo/test), bukan jam peramban.
  const defaultAt = at || toWibInput(d.as_of);

  async function save(v: FormValues) {
    await act("save", `/api/v1/broadcasts/${id}`, "PATCH", { revision: b.revision, ...v }, "Draf disimpan");
    setPreview(null);
  }

  return (
    <>
      <Link href="/broadcast" className={styles.row} style={{ minHeight: 44, color: "var(--muted)", textDecoration: "none", fontSize: 13 }}>
        <ArrowLeft size={15} aria-hidden="true" /> Semua broadcast
      </Link>
      <PageHeader
        title={b.name}
        sub={
          <span className={styles.row}>
            <StatusBadge tone={modeTone(b.mode)}>{b.mode_label}</StatusBadge>
            <StatusBadge tone={broadcastTone(b.status)}>{b.status_label}</StatusBadge>
            <span>Versi {b.version}{b.approved_version ? ` · disetujui v${b.approved_version}` : ""}</span>
          </span>
        }
        actions={
          <>
            {canControl && (b.status === "scheduled" || b.status === "running") ? <Button icon={<Pause size={16} aria-hidden="true" />} disabled={busy !== null} onClick={() => act("pause", `/api/v1/broadcasts/${id}/pause`, "POST", {}, "Broadcast dijeda")}>Jeda</Button> : null}
            {canApprove && b.status === "paused" ? <Button icon={<Play size={16} aria-hidden="true" />} disabled={busy !== null} onClick={() => act("resume", `/api/v1/broadcasts/${id}/resume`, "POST", {}, "Broadcast dilanjutkan")}>Lanjut</Button> : null}
            {canControl && !["completed", "cancelled"].includes(b.status) ? <Button icon={<X size={16} aria-hidden="true" />} onClick={() => setCancelOpen(true)}>{started ? "Batalkan sisa" : "Batalkan"}</Button> : null}
            {canControl && !halted ? <Button tone="danger" icon={<OctagonAlert size={16} aria-hidden="true" />} onClick={() => setStop(true)}>Henti darurat</Button> : null}
          </>
        }
      />

      {halted ? (
        <div className={styles.halt}>
          <Notice tone="red" live>{`Pengiriman dihentikan${d.sender.reason ? `: ${d.sender.reason}` : ""}. Pesan ditahan sampai dipulihkan.`}</Notice>
          {canApprove ? <Button onClick={() => setRecover(true)}>Pulihkan pengiriman</Button> : null}
        </div>
      ) : null}
      {err ? <div style={{ marginBottom: 12 }}><Notice tone="red" live>{err}</Notice></div> : null}

      <ol className={styles.stepper} aria-label="Langkah broadcast">
        {STEPS.map((s, i) => {
          const n = i + 1;
          const state = n < step || (n === step && step === 6) ? "done" : n === step ? "current" : "todo";
          return (
            <li key={s.id} className={`${styles.step} ${state === "done" ? styles.done : state === "current" ? styles.current : ""}`} aria-current={state === "current" ? "step" : undefined}>
              <a href={`#${s.id === "pesan" ? "segmen" : s.id}`}><span className={styles.n} aria-hidden="true">{n}</span>{s.label}</a>
            </li>
          );
        })}
      </ol>

      <div className={styles.stack}>
        <section id="segmen" className={styles.section} aria-label="Segmen dan pesan">
          <Panel title="Segmen dan pesan" pad>
            {b.status === "approved" ? <div style={{ marginBottom: 12 }}><Notice tone="amber">Mengubah isi membatalkan persetujuan dan menaikkan versi. Daftar calon beku dibuang.</Notice></div> : null}
            {opts.data ? (
              <BroadcastForm
                key={`${b.id}-${b.revision}`}
                options={opts.data}
                initial={b}
                busy={busy === "save"}
                submitLabel="Simpan draf"
                onSubmit={save}
                disabledReason={!editable ? "Isi tidak dapat diubah setelah dijadwalkan. Batalkan dulu bila perlu perubahan." : !canWrite ? "Peran Anda hanya dapat melihat draf ini." : null}
              />
            ) : <Skeleton width="60%" height={20} />}
          </Panel>
        </section>

        <section id="tinjau" className={styles.section} aria-label="Tinjau audiens">
          <Panel title="Tinjau audiens" pad action={canWrite && b.status === "draft" ? <Button size="small" disabled={busy !== null} onClick={async () => { const r = await act<PreviewResult>("preview", `/api/v1/broadcasts/${id}/preview`, "POST", {}, "Audiens diperiksa"); if (r) setPreview(r); }}>{busy === "preview" ? "Memeriksa…" : counts ? "Periksa ulang" : "Periksa audiens"}</Button> : undefined}>
            {counts ? (
              <>
                <table className={styles.counts}>
                  <caption className="sr-only" style={{ position: "absolute", left: -9999 }}>Rincian audiens</caption>
                  <tbody>
                    <tr><th scope="row">Daftar awal (kontak unik)</th><td>{num(counts.initial)}</td></tr>
                    {REASON_ORDER.map((r) => (
                      <tr key={r}>
                        <th scope="row">
                          <details>
                            <summary>{labels[r]}</summary>
                            <ul className={styles.sample} aria-label={`Contoh ${labels[r]}`}>
                              {(samples[r] ?? []).map((s, i) => <li key={i}><span>{s.name ?? "Disembunyikan"} · {s.phone}</span><span>{s.detail ?? ""}</span></li>)}
                              {(samples[r] ?? []).length === 0 ? <li>Tidak ada contoh.</li> : null}
                            </ul>
                          </details>
                        </th>
                        <td>−{num(counts.excluded[r])}</td>
                      </tr>
                    ))}
                    <tr className={styles.total}>
                      <th scope="row">
                        <details open>
                          <summary>Calon akhir</summary>
                          <ul className={styles.sample} aria-label="Contoh calon penerima">
                            {(samples.eligible ?? []).map((s, i) => <li key={i}><span>{s.name ?? "Disembunyikan"} · {s.phone}</span></li>)}
                          </ul>
                        </details>
                      </th>
                      <td>{num(counts.eligible)}</td>
                    </tr>
                  </tbody>
                </table>
                <p className={`${styles.mini} ${styles.muted}`} style={{ margin: "10px 0 0" }}>
                  {preview ? (preview.balanced ? "Jumlah cocok: daftar awal = calon akhir + semua pengecualian. " : "Jumlah tidak cocok. ") : ""}
                  Satu alasan utama per kontak. {d.broadcast.audience_frozen_at ? `Daftar dibekukan ${fmtDateTime(d.broadcast.audience_frozen_at)}.` : "Daftar belum dibekukan; dibekukan saat disetujui."}
                </p>
              </>
            ) : (
              <p className={styles.muted} style={{ margin: 0 }}>Audiens belum diperiksa. Periksa audiens untuk melihat calon penerima dan alasan pengecualian sebelum meminta persetujuan.</p>
            )}
            <h3 style={{ fontSize: 14, margin: "18px 0 0" }}>Pratinjau pesan</h3>
            <div className={styles.cases}>
              {d.preview.map((c) => (
                <div key={c.label} className={`${styles.case} ${c.blocked ? styles.blocked : ""}`}>
                  <b>{c.label}{c.blocked ? " · pesan diblokir" : ""}</b>
                  {c.text}
                </div>
              ))}
            </div>
            <p className={`${styles.mini} ${styles.muted}`} style={{ margin: "8px 0 0" }}>Pratinjau memakai data uji, bukan data pelanggan.</p>
          </Panel>
        </section>

        <section id="persetujuan" className={styles.section} aria-label="Persetujuan">
          <Panel title="Persetujuan pemilik" pad>
            {b.status === "draft" ? (
              <>
                <p style={{ margin: "0 0 12px" }}>
                  Pemilik menyetujui isi versi {b.version}, calon penerima yang dibekukan, mode {b.mode_label} dan jadwal. {d.cost.note}
                </p>
                {canApprove ? (
                  <Button variant="primary" disabled={!counts || busy !== null || (counts?.eligible ?? 0) === 0} onClick={() => act("approve", `/api/v1/broadcasts/${id}/approve`, "POST", { revision: b.revision, version: b.version }, "Broadcast disetujui")}>
                    {busy === "approve" ? "Menyetujui…" : `Setujui versi ${b.version}`}
                  </Button>
                ) : (
                  <Notice>Hanya pemilik yang dapat menyetujui. Anda dapat menyiapkan draf dan meminta pemilik meninjaunya.</Notice>
                )}
                {canApprove && !counts ? <p className={`${styles.mini} ${styles.muted}`}>Periksa audiens dulu.</p> : null}
              </>
            ) : b.approved_at ? (
              <p style={{ margin: 0 }}>Disetujui {fmtDateTime(b.approved_at)} · versi {b.approved_version} · {num(counts?.eligible ?? 0)} penerima dibekukan. Penerima baru menunggu persetujuan berikutnya.</p>
            ) : <p style={{ margin: 0 }}>Belum disetujui.</p>}
          </Panel>
        </section>

        <section id="jadwal" className={styles.section} aria-label="Jadwal">
          <Panel title="Jadwal" pad>
            {b.status === "approved" ? (
              canApprove ? (
                <form onSubmit={(e: FormEvent) => { e.preventDefault(); setConfirm(true); }}>
                  <label className={styles.field} htmlFor="jadwal-at" style={{ maxWidth: 320 }}>
                    Waktu kirim (WIB)
                    <input id="jadwal-at" type="datetime-local" value={defaultAt} onChange={(e) => setAt(e.target.value)} />
                    <span className={styles.hint}>Kirim pukul 09.00–18.00 WIB. Di luar jam itu pesan ditahan sampai jam berikutnya.</span>
                  </label>
                  <div className={styles.actions} style={{ justifyContent: "flex-start" }}>
                    <Button type="submit" variant="primary" disabled={busy !== null}>{`Jadwalkan (${b.mode_label})`}</Button>
                  </div>
                </form>
              ) : <Notice>Hanya pemilik yang dapat menjadwalkan.</Notice>
            ) : b.scheduled_at ? (
              <p style={{ margin: 0 }}>Terjadwal {fmtDateTime(b.scheduled_at)}{b.expires_at ? ` · batas waktu ${fmtDateTime(b.expires_at)}` : ""}. Setiap penerima diperiksa ulang tepat sebelum pesan keluar.</p>
            ) : <p className={styles.muted} style={{ margin: 0 }}>Jadwal tersedia setelah disetujui.</p>}
          </Panel>
        </section>

        {started ? <Results id={id} b={b} onReload={detail.reload} canControl={canControl} sim={canDemo && d.sender.transport === "recording"} /> : null}

        {canDemo && d.sender.transport === "recording" ? <SimPanel onDone={detail.reload} /> : null}
      </div>

      <Dialog open={confirm} onClose={() => setConfirm(false)} title={`Konfirmasi jadwal · ${b.mode_label}`}>
        <p style={{ margin: "0 0 12px" }}>
          {b.mode === "simulation" ? "Simulasi: pesan hanya direkam oleh transport tiruan. Tidak ada pesan yang dikirim ke penyedia WhatsApp." : `Mode ${b.mode_label}.`}
        </p>
        <p className={styles.muted} style={{ margin: 0 }}>{num(counts?.eligible ?? 0)} penerima · versi {b.version} · {fmtDateTime(fromWibInput(defaultAt) ?? d.as_of)}</p>
        <div className={styles.actions}>
          <Button onClick={() => setConfirm(false)}>Batal</Button>
          <Button variant="primary" disabled={busy !== null} onClick={async () => { const r = await act("schedule", `/api/v1/broadcasts/${id}/schedule`, "POST", { revision: b.revision, scheduled_at: fromWibInput(defaultAt) }, "Broadcast dijadwalkan"); if (r !== null) setConfirm(false); else setConfirm(false); }}>
            {busy === "schedule" ? "Menjadwalkan…" : "Jadwalkan"}
          </Button>
        </div>
      </Dialog>

      <CancelDialog open={cancelOpen} onClose={() => setCancelOpen(false)} onSubmit={async (reason) => { await act("cancel", `/api/v1/broadcasts/${id}/cancel`, "POST", { reason }, "Broadcast dibatalkan"); setCancelOpen(false); }} busy={busy === "cancel"} started={started} />
      <EmergencyStopDialog open={stop} onClose={() => setStop(false)} onDone={detail.reload} />
      <RecoverDialog open={recover} onClose={() => setRecover(false)} onDone={detail.reload} unresolved={d.sender.unresolved} />
    </>
  );
}

function CancelDialog({ open, onClose, onSubmit, busy, started }: { open: boolean; onClose: () => void; onSubmit: (reason: string) => void; busy: boolean; started: boolean }) {
  const id = useId();
  const [reason, setReason] = useState("");
  const [err, setErr] = useState<string | null>(null);
  return (
    <Dialog open={open} onClose={onClose} title={started ? "Batalkan sisa antrean" : "Batalkan broadcast"}>
      <form onSubmit={(e) => { e.preventDefault(); if (reason.trim().length < 3) return setErr("Isi alasan pembatalan."); onSubmit(reason.trim()); }} noValidate>
        <Notice tone="amber">{started ? "Pesan yang belum keluar dibatalkan. Pesan yang sudah terkirim tidak dapat ditarik." : "Draf dibatalkan dan tidak dapat dijadwalkan lagi."}</Notice>
        <label className={styles.field} htmlFor={`${id}-r`}>
          Alasan
          <textarea id={`${id}-r`} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} aria-invalid={!!err} />
          {err ? <span className={styles.err} role="alert">{err}</span> : null}
        </label>
        <div className={styles.actions}>
          <Button onClick={onClose} disabled={busy}>Kembali</Button>
          <Button type="submit" variant="primary" tone="danger" disabled={busy}>{busy ? "Membatalkan…" : "Batalkan"}</Button>
        </div>
      </form>
    </Dialog>
  );
}

const TILES: { key: string; label: string }[] = [
  { key: "queued", label: "Masuk antrean" },
  { key: "held", label: "Ditahan" },
  { key: "sending", label: "Sedang dikirim" },
  { key: "accepted", label: "Diterima penyedia" },
  { key: "delivered", label: "Sampai" },
  { key: "read", label: "Dibaca" },
  { key: "replied", label: "Dibalas" },
  { key: "unknown", label: "Belum diketahui" },
  { key: "blocked", label: "Diblokir" },
  { key: "failed", label: "Gagal" },
  { key: "cancelled", label: "Dibatalkan" },
];

const FILTERS: { v: "" | MessageStatus; l: string }[] = [
  { v: "", l: "Semua status" }, { v: "queued", l: "Masuk antrean" }, { v: "accepted", l: "Diterima penyedia" }, { v: "delivered", l: "Sampai" }, { v: "unknown", l: "Belum diketahui" },
  { v: "blocked", l: "Diblokir" }, { v: "failed", l: "Gagal" }, { v: "cancelled", l: "Dibatalkan" },
];

function Results({ id, b, onReload, canControl, sim }: { id: string; b: BroadcastDto; onReload: () => void; canControl: boolean; sim: boolean }) {
  const [filter, setFilter] = useState<"" | MessageStatus>("");
  const [offset, setOffset] = useState(0);
  const toast = useToast();
  const [checking, setChecking] = useState<string | null>(null);
  const q = `/api/v1/broadcasts/${id}/messages?limit=20&offset=${offset}${filter ? `&status=${filter}` : ""}`;
  const list = useApi<MessageList>(q, { revalidateOn: ["contact"] });
  const st = b.stats;
  // Hasil berubah di server (kirim, callback, STOP): muat ulang daftar pesan, bukan hanya angka ringkasan.
  const statsKey = JSON.stringify(st);
  const seen = useRef(statsKey);
  const { reload: reloadList } = list;
  useEffect(() => {
    if (seen.current === statsKey) return;
    seen.current = statsKey;
    reloadList();
  }, [statsKey, reloadList]);
  const queuedPlain = Math.max(0, (st.queued ?? 0) - (st.held ?? 0));
  const val = (k: string) => (k === "queued" ? queuedPlain : (st[k] ?? 0));

  async function simulate(mid: string, body: Record<string, unknown>, ok: string) {
    setChecking(mid);
    try {
      await mutate("/api/v1/demo/woowa", "POST", body);
      toast.show(ok);
      list.reload();
      onReload();
    } catch (e) {
      toast.show(e instanceof MutationError ? e.message : "Gagal");
    } finally {
      setChecking(null);
    }
  }

  async function check(mid: string) {
    setChecking(mid);
    try {
      await mutate(`/api/v1/woowa/messages/${mid}/check`, "POST", {});
      toast.show("Status diperiksa");
      list.reload();
      onReload();
    } catch (e) {
      toast.show(e instanceof MutationError ? e.message : "Gagal memeriksa status");
    } finally {
      setChecking(null);
    }
  }

  return (
    <section id="hasil" className={styles.section} aria-label="Hasil">
      <Panel title="Hasil" pad>
        <dl className={styles.tiles}>
          {TILES.map((t) => <div key={t.key} className={styles.tile}><dt>{t.label}</dt><dd>{num(val(t.key))}</dd></div>)}
        </dl>
        <p className={`${styles.mini} ${styles.muted}`} style={{ margin: "0 0 14px" }}>
          Sampai, dibaca dan dibalas dihitung hanya bila ada bukti dari penyedia. Diterima penyedia belum berarti sampai.
        </p>
        <label className={styles.field} htmlFor="hasil-filter" style={{ maxWidth: 260, marginTop: 0 }}>
          Tampilkan
          <select id="hasil-filter" value={filter} onChange={(e) => { setFilter(e.target.value as "" | MessageStatus); setOffset(0); }}>
            {FILTERS.map((f) => <option key={f.v} value={f.v}>{f.l}</option>)}
          </select>
        </label>
        <div className={styles.tableWrap} style={{ marginTop: 12 }}>
          {list.error ? <Notice tone="red" live>{list.error.message}</Notice> : !list.data ? <Skeleton width="60%" height={18} /> : list.data.items.length === 0 ? <p className={styles.muted}>Tidak ada pesan pada filter ini.</p> : (
            <table className={styles.table}>
              <caption style={{ position: "absolute", left: -9999 }}>Pesan per penerima</caption>
              <thead><tr><th scope="col">Penerima</th><th scope="col">Status</th><th scope="col">Keterangan</th><th scope="col">Bukti</th><th scope="col"><span style={{ position: "absolute", left: -9999 }}>Aksi</span></th></tr></thead>
              <tbody>
                {list.data.items.map((m) => (
                  <tr key={m.id}>
                    <td>{m.name ?? "Disembunyikan"}<small>{m.phone}</small></td>
                    <td><StatusBadge tone={messageTone(m.status)}>{m.status_label}</StatusBadge></td>
                    <td>{m.reason || <span className={styles.muted}>—</span>}{m.attempts > 1 ? <small>{m.attempts} percobaan</small> : null}</td>
                    <td>{m.evidence ?? <span className={styles.muted}>—</span>}</td>
                    <td>
                      <span className={styles.row}>
                        {m.can_check && canControl ? <Button size="small" disabled={checking !== null} onClick={() => check(m.id)}>{checking === m.id ? "Memeriksa…" : "Periksa status"}</Button> : null}
                        {sim && m.status === "accepted" ? <Button size="small" disabled={checking !== null} onClick={() => simulate(m.id, { action: "callback", message_id: m.id, kind: "delivered" }, "Callback sampai dicatat")}>Simulasi: sampai</Button> : null}
                        {sim && (m.status === "accepted" || m.status === "queued" || m.status === "delivered") ? <Button size="small" disabled={checking !== null} onClick={() => simulate(m.id, { action: "stop_reply", message_id: m.id, text: "STOP" }, "STOP dicatat")}>Simulasi: STOP</Button> : null}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        {list.data && list.data.total > 20 ? (
          <div className={styles.pager}>
            <span className={styles.mini}>{offset + 1}–{Math.min(offset + 20, list.data.total)} dari {num(list.data.total)}</span>
            <Button size="small" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 20))}>Sebelumnya</Button>
            <Button size="small" disabled={offset + 20 >= list.data.total} onClick={() => setOffset(offset + 20)}>Berikutnya</Button>
          </div>
        ) : null}
      </Panel>
    </section>
  );
}

const SCRIPTS = [
  { v: "accept", l: "Diterima penyedia" }, { v: "timeout_received", l: "Timeout (pesan sebenarnya diterima)" }, { v: "timeout_lost", l: "Timeout (pesan hilang)" },
  { v: "reject_temporary", l: "Ditolak sementara" }, { v: "reject_permanent", l: "Ditolak permanen" },
];

/** Kontrol skenario simulasi. Hanya muncul dengan transport perekam dan izin kontrol demo. */
function SimPanel({ onDone }: { onDone: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [script, setScript] = useState("accept");
  const [msg, setMsg] = useState<string | null>(null);
  async function call(body: Record<string, unknown>, ok: string) {
    setBusy(true);
    setMsg(null);
    try {
      const r = await mutate<Record<string, unknown>>("/api/v1/demo/woowa", "POST", body);
      toast.show(ok);
      setMsg(JSON.stringify(r).slice(0, 160));
      onDone();
    } catch (e) {
      setMsg(e instanceof MutationError ? e.message : "Gagal");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className={styles.sim} aria-label="Kontrol simulasi">
      <h3>Kontrol simulasi (hanya demo dan uji)</h3>
      <p className={styles.mini} style={{ margin: "0 0 10px" }}>Transport tiruan hanya merekam. Jam simulasi sama dengan jam Pipeline CRM.</p>
      <div className={styles.row}>
        <Button size="small" disabled={busy} onClick={() => call({ action: "run" }, "Antrean dijalankan")}>Jalankan antrean</Button>
        <Button size="small" disabled={busy} onClick={() => call({ action: "advance", minutes: 60 }, "Jam maju 1 jam")}>Majukan 1 jam</Button>
        <Button size="small" disabled={busy} onClick={() => call({ action: "advance", minutes: 1440 }, "Jam maju 1 hari")}>Majukan 1 hari</Button>
        <Button size="small" disabled={busy} onClick={() => call({ action: "check_unknown" }, "Status diperiksa")}>Periksa semua status</Button>
      </div>
      <div className={styles.row} style={{ marginTop: 10 }}>
        <label className={styles.mini} htmlFor="sim-script">Hasil transport berikutnya</label>
        <select id="sim-script" value={script} onChange={(e) => setScript(e.target.value)} style={{ width: "auto", minHeight: 36 }}>
          {SCRIPTS.map((s) => <option key={s.v} value={s.v}>{s.l}</option>)}
        </select>
        <Button size="small" disabled={busy} onClick={() => call({ action: "script", mode: script }, "Skrip transport diatur")}>Atur</Button>
      </div>
      {msg ? <p className={styles.mini} role="status" style={{ margin: "10px 0 0", overflowWrap: "anywhere" }}>{msg}</p> : null}
    </section>
  );
}
