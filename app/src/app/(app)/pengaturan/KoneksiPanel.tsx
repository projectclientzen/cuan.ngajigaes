"use client";

import { useId, useState, type FormEvent } from "react";
import { Button, Notice, Panel, PanelSkeleton, Row, StatusBadge, useToast, type BadgeTone } from "@/components/ui";
import { fmtDateTime } from "@/domain/format";
import { wibDate } from "@/domain/metrics";
import { useApi } from "@/features/api";
import { MutationError, mutate } from "@/features/crm/mutate";
import { LoadError } from "@/features/ui";
import styles from "@/features/woowa/woowa.module.css";
import type { IntegrasiStatus } from "@/types/integrasi";

const URL_STATUS = "/api/v1/integrations/connections";

const KIND: Record<string, string> = { nightly: "Harian", backfill: "Tarik ulang", poll: "Berkala", reconcile: "Rekonsiliasi", manual: "Manual" };
const RUN: Record<string, { label: string; tone: BadgeTone }> = {
  running: { label: "Berjalan", tone: "gray" },
  succeeded: { label: "Selesai", tone: "green" },
  partial: { label: "Sebagian", tone: "amber" },
  failed: { label: "Gagal", tone: "red" },
  cancelled: { label: "Dibatalkan", tone: "gray" },
};
const ACCOUNT: Record<string, { label: string; tone: BadgeTone }> = {
  ok: { label: "Terhubung", tone: "green" },
  pending_validation: { label: "Menunggu validasi", tone: "gray" },
  access_error: { label: "Akses gagal", tone: "red" },
  disabled: { label: "Nonaktif", tone: "gray" },
};

const ada = (v: boolean) => <StatusBadge tone={v ? "green" : "amber"}>{v ? "Ada" : "Tidak ada"}</StatusBadge>;

/** Kirim satu mutasi: status sibuk, pesan galat di form, toast saat berhasil. */
function useSave(done: () => void) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save(url: string, method: "PUT" | "POST", body: unknown, ok: string) {
    setBusy(true);
    setError(null);
    try {
      await mutate(url, method, body);
      toast.show(ok);
      done();
    } catch (e) {
      setError(e instanceof MutationError ? e.message : "Gagal menyimpan. Muat ulang lalu periksa.");
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, save };
}

const galat = (m: string | null) => (m ? <Notice tone="red" live>{m}</Notice> : null);

/** Pengaturan > Integrasi (pemilik): koneksi Scalev, tarik ulang order, akun iklan Meta. Tanpa nilai rahasia. */
export function KoneksiPanel({ canWrite }: { canWrite: boolean }) {
  const { data, error, reload } = useApi<IntegrasiStatus>(URL_STATUS, { revalidateOn: ["source"] });
  if (error) return <LoadError error={error} onRetry={reload} what="koneksi" />;
  if (!data) return <PanelSkeleton height={320} label="Memuat koneksi" />;
  if (!data.available) {
    return (
      <Panel pad title="Koneksi Scalev dan Meta">
        <Notice>Mode demo tidak menyimpan koneksi. Form tersedia di mode test dan live.</Notice>
      </Panel>
    );
  }
  return (
    <>
      <ScalevPanel key={JSON.stringify(data.scalev)} data={data} canWrite={canWrite} reload={reload} />
      <SyncPanel data={data} canWrite={canWrite} reload={reload} />
      <MetaPanel data={data} canWrite={canWrite} reload={reload} />
    </>
  );
}

interface Props {
  data: IntegrasiStatus;
  canWrite: boolean;
  reload: () => void;
}

function ScalevPanel({ data, canWrite, reload }: Props) {
  const id = useId();
  const c = data.scalev;
  const [storeId, setStoreId] = useState(c?.store_id_scalev ?? "");
  const [webhook, setWebhook] = useState(c ? (c.webhook_secret_ref ?? "") : "env:SCALEV_WEBHOOK_SIGNING_SECRET");
  const [apiKey, setApiKey] = useState(c?.api_key_ref ?? "env:SCALEV_API_KEY");
  const [enabled, setEnabled] = useState(c?.enabled ?? true);
  const { busy, error, save } = useSave(reload);
  function submit(e: FormEvent) {
    e.preventDefault();
    void save("/api/v1/integrations/scalev", "PUT", { store_id_scalev: storeId.trim(), webhook_secret_ref: webhook.trim() || null, api_key_ref: apiKey.trim(), enabled }, "Koneksi Scalev disimpan");
  }
  return (
    <Panel pad title="Koneksi Scalev">
      {c ? (
        <>
          <Row label="Rahasia webhook di server" sub={c.webhook_secret_ref ?? "Referensi belum diisi"} value={ada(c.webhook_secret_present)} />
          <Row label="Kunci API di server" sub={c.api_key_ref} value={ada(c.api_key_present)} />
        </>
      ) : (
        <Notice>Toko ini belum punya koneksi Scalev.</Notice>
      )}
      {data.mode === "live" && !data.connectors_enabled ? <Notice tone="amber">CONNECTORS_ENABLED di server masih mati: tidak ada tarik order.</Notice> : null}
      <form onSubmit={submit} noValidate>
        <label className={styles.field} htmlFor={`${id}-s`}>
          ID toko Scalev
          <input id={`${id}-s`} value={storeId} disabled={!canWrite} onChange={(e) => setStoreId(e.target.value)} autoComplete="off" />
        </label>
        <label className={styles.field} htmlFor={`${id}-w`}>
          Nama referensi rahasia webhook
          <input id={`${id}-w`} value={webhook} disabled={!canWrite} onChange={(e) => setWebhook(e.target.value)} autoComplete="off" spellCheck={false} aria-describedby={`${id}-wh`} />
          <span className={styles.hint} id={`${id}-wh`}>Nama variabel di server, misalnya env:SCALEV_WEBHOOK_SIGNING_SECRET. Jangan tempel nilai rahasianya.</span>
        </label>
        <label className={styles.field} htmlFor={`${id}-k`}>
          Nama referensi kunci API
          <input id={`${id}-k`} value={apiKey} disabled={!canWrite} onChange={(e) => setApiKey(e.target.value)} autoComplete="off" spellCheck={false} aria-describedby={`${id}-kh`} />
          <span className={styles.hint} id={`${id}-kh`}>Satu akun Scalev hanya untuk satu toko: kunci yang sama ditolak di toko kedua.</span>
        </label>
        <div className={styles.checks}>
          <label><input type="checkbox" checked={enabled} disabled={!canWrite} onChange={(e) => setEnabled(e.target.checked)} /> Koneksi Scalev aktif</label>
        </div>
        {galat(error)}
        <div className={styles.actions}>
          <Button type="submit" variant="primary" disabled={!canWrite || busy}>Simpan koneksi Scalev</Button>
        </div>
      </form>
    </Panel>
  );
}

function SyncPanel({ data, canWrite, reload }: Props) {
  const id = useId();
  const today = wibDate(new Date());
  const [from, setFrom] = useState(() => wibDate(new Date(Date.now() - 89 * 86_400_000)));
  const [to, setTo] = useState(today);
  const { busy, error, save } = useSave(reload);
  function submit(e: FormEvent) {
    e.preventDefault();
    void save("/api/v1/integrations/scalev/sync", "POST", { from, to }, "Tarik order masuk antrean");
  }
  return (
    <Panel pad title="Tarik ulang order Scalev">
      <form onSubmit={submit} noValidate>
        <div className={styles.fields}>
          <label className={styles.field} htmlFor={`${id}-f`}>
            Dari tanggal
            <input id={`${id}-f`} type="date" value={from} max={today} disabled={!canWrite} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label className={styles.field} htmlFor={`${id}-t`}>
            Sampai tanggal
            <input id={`${id}-t`} type="date" value={to} max={today} disabled={!canWrite} onChange={(e) => setTo(e.target.value)} />
          </label>
        </div>
        <p className={styles.muted}>Rentang mengikuti waktu order terakhir diubah di Scalev (WIB), paling panjang 90 hari. Order yang sudah ada tidak dihitung dua kali.</p>
        {galat(error)}
        {data.sync.busy ? <Notice live>Tarik order sedang antre atau berjalan.</Notice> : null}
        <div className={styles.actions}>
          <Button onClick={reload}>Muat ulang status</Button>
          <Button type="submit" variant="primary" disabled={!canWrite || busy || data.sync.busy || !data.scalev?.enabled}>Tarik ulang</Button>
        </div>
      </form>
      {data.sync.runs.length === 0 ? (
        <p className={styles.muted}>Belum pernah menarik order.</p>
      ) : (
        data.sync.runs.map((r) => (
          <Row
            key={r.started_at}
            label={`${KIND[r.kind] ?? r.kind} · ${fmtDateTime(r.started_at)}`}
            sub={r.result ? `Baru ${r.result.baru}, berubah ${r.result.berubah}, sama ${r.result.sama}, gagal ${r.result.gagal}${r.kind === "nightly" ? `, selisih ${r.result.selisih}` : ""}` : undefined}
            value={<StatusBadge tone={RUN[r.status]?.tone ?? "gray"}>{RUN[r.status]?.label ?? r.status}</StatusBadge>}
          />
        ))
      )}
    </Panel>
  );
}

function MetaPanel({ data, canWrite, reload }: Props) {
  const id = useId();
  const [account, setAccount] = useState("");
  const { busy, error, save } = useSave(reload);
  const put = (account_id: string, enabled: boolean, ok: string) => save("/api/v1/integrations/meta-accounts", "PUT", { account_id, enabled }, ok);
  function submit(e: FormEvent) {
    e.preventDefault();
    void put(account.trim(), true, "Akun iklan disimpan").then(() => setAccount(""));
  }
  return (
    <Panel pad title="Akun iklan Meta">
      <Row label="Token Meta di server" sub="env:META_ACCESS_TOKEN" value={ada(data.meta_token_present)} />
      <Row label="Versi Graph API" sub="META_GRAPH_VERSION" value={ada(data.meta_graph_version_present)} />
      <Row label="Sinkron Meta" sub="META_SYNC_ENABLED" value={<StatusBadge tone={data.meta_sync_enabled ? "green" : "gray"}>{data.meta_sync_enabled ? "Nyala" : "Mati"}</StatusBadge>} />
      {data.meta_accounts.map((a) => {
        const status = ACCOUNT[a.enabled ? a.status : "disabled"] ?? { label: a.status, tone: "gray" as const };
        return (
          <div key={a.account_id}>
            <Row
              label={`${a.name} (${a.account_id})`}
              sub={a.allowlisted ? "Terdaftar di META_AD_ACCOUNT_IDS" : "Belum terdaftar di META_AD_ACCOUNT_IDS"}
              value={<StatusBadge tone={status.tone}>{status.label}</StatusBadge>}
            />
            <div className={styles.actions}>
              <Button size="small" disabled={!canWrite || busy} onClick={() => void put(a.account_id, !a.enabled, a.enabled ? "Akun iklan dimatikan" : "Akun iklan diaktifkan")}>
                {a.enabled ? "Matikan" : "Aktifkan"} {a.account_id}
              </Button>
            </div>
          </div>
        );
      })}
      <form onSubmit={submit} noValidate>
        <label className={styles.field} htmlFor={`${id}-a`}>
          Tambah ID akun iklan
          <input id={`${id}-a`} value={account} placeholder="act_1234567890" disabled={!canWrite} onChange={(e) => setAccount(e.target.value)} autoComplete="off" spellCheck={false} aria-describedby={`${id}-ah`} />
          <span className={styles.hint} id={`${id}-ah`}>Akun terhubung ke toko yang sedang aktif.</span>
        </label>
        {galat(error)}
        <div className={styles.actions}>
          <Button type="submit" variant="primary" disabled={!canWrite || busy || !account.trim()}>Simpan akun iklan</Button>
        </div>
      </form>
    </Panel>
  );
}
