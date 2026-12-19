"use client";

import "@/features/zod-tanpa-jit";
import { Eye, Pencil } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Button, Dialog, Notice, Panel, PanelSkeleton, Row, StatusBadge, useToast } from "@/components/ui";
import { AWAITING_OWNER } from "@/domain/retention";
import { fmtDateTime } from "@/domain/format";
import type { DataRequestsResponse, RetentionResponse } from "@/types/ops";
import { ApiRequestError, apiFetch, useApi } from "@/features/api";
import { LoadError } from "@/features/ui";

const JSON_HEADERS = { "Content-Type": "application/json" };

function daysLabel(d: number): string {
  if (d % 365 === 0) return `${d / 365} tahun`;
  return `${d} hari`;
}

export function RetentionPanel({ canManage }: { canManage: boolean }) {
  const toast = useToast();
  const [preview, setPreview] = useState(false);
  const r = useApi<RetentionResponse>(`/api/v1/privacy/retention${preview ? "?preview=1" : ""}`, { revalidateOn: ["source"] });
  const [editing, setEditing] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (r.error) return <LoadError error={r.error} onRetry={r.reload} what="retensi data" />;
  const d = r.data;
  if (!d) return <PanelSkeleton height={420} label="Memuat retensi data" />;
  const awaiting = d.decision === "proposed";

  async function runPreview() {
    setFailure(null);
    setBusy(true);
    try {
      await apiFetch("/api/v1/privacy/retention/run", { method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ dry_run: true }) });
      setPreview(true);
      r.reload();
      toast.show("Pratinjau dihitung. Tidak ada data yang diubah.");
    } catch (e) {
      setFailure(e instanceof ApiRequestError ? e.message : "Gagal menghitung pratinjau. Coba lagi.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel pad title="Retensi data pribadi" data-testid="panel-retensi">
      <Row
        label="Status keputusan"
        sub="Masa simpan di bawah dijalankan harian oleh worker pukul 03.00 WIB."
        value={awaiting ? <StatusBadge tone="amber">{`Usulan, ${AWAITING_OWNER}`}</StatusBadge> : <StatusBadge tone="green">Diputuskan pemilik</StatusBadge>}
      />
      {d.items.map((i) => {
        const hit = d.preview ? d.preview[i.kind] : undefined;
        return (
          <Row
            key={i.kind}
            label={`${i.label} · ${i.action === "hapus" ? "dihapus" : "disamarkan"}`}
            sub={`${i.what}${hit !== undefined ? ` Akan terkena sekarang: ${hit}.` : ""}${i.last_run_at ? ` Terakhir jalan ${fmtDateTime(i.last_run_at)} (${i.last_run_count ?? 0}).` : ""}`}
            value={
              <>
                <b data-testid={`retensi-${i.kind}`} style={{ whiteSpace: "nowrap" }}>{daysLabel(i.days)}</b>
                {i.days !== i.proposed_days ? <small> (usulan {daysLabel(i.proposed_days)})</small> : null}
              </>
            }
          />
        );
      })}
      {awaiting ? <Notice tone="amber">{`Masa simpan ${AWAITING_OWNER} (B4). Angka di atas adalah usulan. Nomor opt-out tetap diblokir dan angka keuangan tidak pernah dihapus oleh retensi.`}</Notice> : null}
      {d.runner === "demo" ? <Notice>Demo tidak menyimpan data jangka panjang, jadi pembersihan tidak dijalankan. Pratinjau selalu 0.</Notice> : null}
      {failure ? (
        <Notice tone="red" live>
          {failure}
        </Notice>
      ) : null}
      {canManage ? (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 12 }}>
          <Button disabled={busy} icon={<Eye size={17} aria-hidden="true" />} onClick={runPreview}>
            Pratinjau (dry-run)
          </Button>
          <Button icon={<Pencil size={17} aria-hidden="true" />} onClick={() => setEditing(true)}>
            Ubah masa simpan
          </Button>
        </div>
      ) : null}
      {editing ? (
        <EditDialog
          data={d}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            toast.show("Masa simpan disimpan sebagai keputusan pemilik.");
            r.reload();
          }}
        />
      ) : null}
    </Panel>
  );
}

function EditDialog({ data, onClose, onSaved }: { data: RetentionResponse; onClose: () => void; onSaved: () => void }) {
  const [vals, setVals] = useState<Record<string, string>>(() => Object.fromEntries(data.items.map((i) => [i.kind, String(i.days)])));
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      const policy = Object.fromEntries(data.items.map((i) => [i.kind, Number(vals[i.kind])]));
      await apiFetch("/api/v1/privacy/retention", { method: "PUT", headers: JSON_HEADERS, body: JSON.stringify({ policy }) });
      onSaved();
    } catch (x) {
      setErr(x instanceof ApiRequestError ? x.message : "Gagal menyimpan. Coba lagi.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open onClose={onClose} title="Ubah masa simpan data">
      <form onSubmit={submit}>
        <p>Menyimpan menjadikan angka ini keputusan pemilik. Server menolak nilai di bawah batas bawah tiap jenis.</p>
        {data.items.map((i) => (
          <label key={i.kind} style={{ display: "block", marginTop: 12, fontSize: 13, fontWeight: 600 }}>
            {`${i.label} (hari, minimal ${i.min_days})`}
            <input type="number" required min={i.min_days} max={3650} step={1} value={vals[i.kind]} onChange={(e) => setVals((v) => ({ ...v, [i.kind]: e.target.value }))} style={{ display: "block", marginTop: 6, fontWeight: 400 }} />
          </label>
        ))}
        {err ? (
          <div style={{ marginTop: 12 }}>
            <Notice tone="red" live>
              {err}
            </Notice>
          </div>
        ) : null}
        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 16 }}>
          <Button onClick={onClose}>Batal</Button>
          <Button type="submit" variant="primary" disabled={busy}>
            {busy ? "Menyimpan…" : "Simpan keputusan"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

const SUMMARY_LABEL: Record<string, string> = {
  identities: "identitas dikosongkan",
  consent_revoked: "izin dicabut",
  tokens_cancelled: "alur dibatalkan",
  messages_cancelled: "pesan antre dibatalkan",
  numbers_blocked: "nomor diblokir",
  tasks_cleaned: "tugas dibersihkan",
  messages_cleaned: "pesan dibersihkan",
  payloads_redacted: "payload event disamarkan",
  payloads_pending: "payload menunggu diproses",
  fields: "kolom dikoreksi",
};

export function DataRequestsPanel() {
  const r = useApi<DataRequestsResponse>("/api/v1/privacy/requests", { revalidateOn: ["contact"] });
  if (r.error) return <LoadError error={r.error} onRetry={r.reload} what="permintaan data pelanggan" />;
  if (!r.data) return <PanelSkeleton height={180} label="Memuat permintaan data" />;
  return (
    <Panel pad title="Permintaan data pelanggan" data-testid="panel-permintaan-data">
      {r.data.items.length === 0 ? (
        <p style={{ margin: "8px 0 0", fontSize: 14, color: "var(--muted, #5b6b64)" }} data-testid="permintaan-kosong">
          Belum ada permintaan koreksi atau hapus. Mulai dari halaman detail kontak.
        </p>
      ) : (
        <div data-testid="permintaan-daftar">
          {r.data.items.slice(0, 10).map((x) => (
            <Row
              key={x.id}
              label={`${x.kind === "erase" ? "Hapus data" : "Koreksi data"} · ${x.reason}`}
              sub={`${fmtDateTime(x.at)}${x.by ? ` · ${x.by}` : ""}${Object.keys(x.summary).length ? ` · ${Object.entries(x.summary).filter(([, v]) => Number(v) > 0).map(([k, v]) => `${v} ${SUMMARY_LABEL[k] ?? k}`).join(", ")}` : ""}`}
              value={<StatusBadge tone={x.kind === "erase" ? "amber" : "gray"}>{x.kind === "erase" ? "Dihapus" : "Dikoreksi"}</StatusBadge>}
            />
          ))}
        </div>
      )}
      <Notice>Hanya pemilik yang dapat mengajukan, dengan MFA segar dan alasan wajib. Angka keuangan dan bukti opt-out tetap disimpan.</Notice>
    </Panel>
  );
}
