"use client";

import { RefreshCw, WifiOff } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { PageHeader } from "@/components/PageHeader";
import { Button, Notice, Panel, PanelSkeleton, Row, StatusBadge, useToast, type BadgeTone } from "@/components/ui";
import { fmtTime } from "@/domain/format";
import type { IntegrationsResponse, MeResponse, SourceKey, SourceState } from "@/types/api";
import { ApiRequestError, apiFetch, useApi } from "@/features/api";
import { LoadError } from "@/features/ui";
import { AlertPanel } from "./AlertPanel";
import { KoneksiPanel } from "./KoneksiPanel";
import { DataRequestsPanel, RetentionPanel } from "./PrivacyPanel";
import { RealSendPanel, SendRulesPanel } from "./WoowaPanel";
import styles from "./pengaturan.module.css";

const STATUS: Record<SourceState, { label: string; tone: BadgeTone }> = {
  live: { label: "Langsung", tone: "green" },
  connected: { label: "Terhubung", tone: "green" },
  stale: { label: "Tertunda", tone: "amber" },
  error: { label: "Gagal", tone: "red" },
  pending_validation: { label: "Menunggu validasi", tone: "gray" },
};

const PURPOSE: Record<SourceKey, string> = { scalev: "Order dan pembayaran", meta: "Baca saja", woowa: "Pesan dan balasan" };

/** `akun`: mode dengan sandi sungguhan (test/live). */
export function PengaturanView({ akun }: { akun: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const integ = useApi<IntegrationsResponse>("/api/v1/integrations", { revalidateOn: ["source"] });
  const me = useApi<MeResponse>("/api/v1/me");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const data = integ.data;
  const stale = data?.integrations.find((i) => i.key === "meta")?.status === "stale";
  const canControl = data?.permissions.includes("demo.control") ?? false;
  const canWrite = data?.permissions.includes("settings.write") ?? false;
  const canManagePrivacy = data?.permissions.includes("privacy.manage") ?? false;
  const canReadSettings = data?.permissions.includes("settings.read") ?? false;

  async function toggle() {
    setBusy(true);
    setFailure(null);
    try {
      // keepalive: permintaan tetap selesai walau halaman langsung berpindah.
      await apiFetch("/api/v1/demo/meta-stale", {
        method: "POST",
        keepalive: true,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stale: !stale }),
      });
      toast.show(stale ? "Data simulasi Meta pulih." : "Simulasi Meta tertunda aktif.");
      integ.reload();
      router.refresh();
    } catch (e) {
      setFailure(e instanceof ApiRequestError ? e.message : "Gagal mengubah simulasi. Coba lagi.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader title="Pengaturan" sub={data?.simulation === false ? "Integrasi, alarm, privasi dan akun." : "Konfigurasi demo lokal."} />
      {integ.error ? (
        <LoadError error={integ.error} onRetry={integ.reload} what="pengaturan" />
      ) : (
        <div className={styles.layout}>
          <div className={styles.col}>
          {!data ? (
            <PanelSkeleton height={400} label="Memuat integrasi" />
          ) : (
            <Panel pad title="Integrasi data">
              {data.integrations.map((i) => (
                <Row
                  key={i.key}
                  label={i.name}
                  sub={`${PURPOSE[i.key]}${i.last_success_at ? ` · ${fmtTime(i.last_success_at)} WIB` : ""}`}
                  value={
                    i.read_only ? (
                      <StatusBadge tone="amber">Baca saja (tidak mengirim)</StatusBadge>
                    ) : (
                      <StatusBadge tone={STATUS[i.status].tone}>{i.key === "meta" && i.status === "live" ? "Terhubung" : STATUS[i.status].label}</StatusBadge>
                    )
                  }
                />
              ))}
              {data.simulation ? <Notice>Ini simulasi 15 Desember 2026. Tidak ada permintaan ke akun asli.</Notice> : null}
              {failure ? (
                <Notice tone="red" live>
                  {failure}
                </Notice>
              ) : null}
              {canControl ? (
                <Button wide disabled={busy} icon={stale ? <RefreshCw size={17} aria-hidden="true" /> : <WifiOff size={17} aria-hidden="true" />} onClick={toggle}>
                  {stale ? "Pulihkan simulasi Meta" : "Simulasikan Meta tertunda"}
                </Button>
              ) : null}
            </Panel>
          )}
          {canReadSettings ? <KoneksiPanel canWrite={canWrite} /> : null}
          <AlertPanel canWrite={canWrite} />
          {canReadSettings ? <SendRulesPanel canWrite={canWrite} /> : null}
          {canReadSettings ? <RealSendPanel canWrite={canWrite} /> : null}
          {canReadSettings ? <RetentionPanel canManage={canManagePrivacy} /> : null}
          {canReadSettings ? <DataRequestsPanel /> : null}
          </div>
          <div className={styles.col}>
          {!me.data ? (
            <PanelSkeleton height={220} label="Memuat profil" />
          ) : (
            <Panel pad title={me.data.simulation ? "Profil demo" : "Profil"}>
              <Row label={me.data.user.name} value={me.data.user.role_label} />
              <Row label="Bisnis" value="NgajiGaes" />
              <Row label="Zona waktu" value="WIB" />
            </Panel>
          )}
          {akun ? (
            <Panel pad title="Akun">
              <Row label="Ganti sandi" sub="Sesi di perangkat lain dikeluarkan setelah diganti." value="Ganti" href="/masuk/sandi" />
              <Row label="Perangkat tepercaya" sub="Browser yang boleh masuk tanpa kode verifikasi." value="Kelola" href="/masuk/mfa" />
            </Panel>
          ) : null}
          </div>
        </div>
      )}
    </>
  );
}
