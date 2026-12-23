"use client";

import { Pencil } from "lucide-react";
import { useState } from "react";
import { PageHeader } from "@/components/PageHeader";
import { Button, EmptyState, GoalCard, Panel, PanelSkeleton, Row } from "@/components/ui";
import { fmtDateTime, num, rp } from "@/domain/format";
import type { TargetResponse } from "@/types/api";
import { useApi } from "@/features/api";
import { qs } from "@/features/period";
import { TargetDialog, monthLabel } from "@/features/target/TargetDialog";
import { LoadError } from "@/features/ui";
import { PnlPanel } from "./PnlPanel";
import styles from "./target.module.css";

export function TargetView() {
  const { data, error, reload } = useApi<TargetResponse>("/api/v1/targets", { revalidateOn: ["target", "order", "payment", "refund", "ad", "source"] });
  const [open, setOpen] = useState(false);
  const t = data?.target;
  const month = t ? monthLabel(t.month) : "Desember";
  const gap = t ? Number(t.gap) : 0;
  const isGross = t?.basis === "gross_profit";
  const money = (v: string | null) => (v === null ? "Belum tersedia" : rp(Number(v)));

  return (
    <>
      <PageHeader
        title="Target bulanan"
        sub={t ? `${month} ${t.month.slice(0, 4)} · ${t.days_closed} dari ${t.days_in_month} hari selesai` : undefined}
        actions={
          t?.can_edit ? (
            <Button variant="primary" icon={<Pencil size={17} aria-hidden="true" />} onClick={() => setOpen(true)}>
              Ubah target
            </Button>
          ) : null
        }
      />
      {error ? (
        <LoadError error={error} onRetry={reload} what="target bulanan" />
      ) : !data || !t ? (
        <div className={styles.layout}>
          <PanelSkeleton height={500} label="Memuat laju omzet" />
          <PanelSkeleton height={337} label="Memuat target" />
        </div>
      ) : t.configured === false ? (
        <>
          <Panel pad>
            <EmptyState
              message={`Target ${month} ${t.month.slice(0, 4)} belum diatur.`}
              action={t.can_edit ? <Button variant="primary" onClick={() => setOpen(true)}>Atur target</Button> : undefined}
            />
          </Panel>
          {data.pnl ? <PnlPanel pnl={data.pnl} target={t} /> : null}
          <TargetDialog open={open} onClose={() => setOpen(false)} target={t} onSaved={reload} />
        </>
      ) : (
        <>
          <div className={styles.layout}>
            <div className={styles.col}>
              <Panel pad title={isGross ? "Laju gross profit bulan ini" : "Laju omzet bulan ini"}>
                <Row label="Target bulanan" sub={isGross ? "Dasar: gross profit (omzet lunas − belanja Meta)" : t.basis === "net_sales" ? "Dasar: penjualan bersih (setelah refund)" : "Dasar: omzet lunas"} value={rp(Number(t.goal))} />
                <Row
                  label="Realisasi"
                  sub={`${isGross ? "Gross profit" : "Omzet lunas"} sampai ${t.days_closed} ${month}${t.actual_state === "complete" ? "" : " · sementara"}`}
                  value={money(t.actual)}
                  href={
                    isGross
                      ? `/keuangan${qs({ from: `${t.month}-01`, to: `${t.month}-${String(t.days_closed).padStart(2, "0")}` })}`
                      : `/data${qs({ status: "paid", from: `${t.month}-01`, to: `${t.month}-${String(t.days_closed).padStart(2, "0")}` })}`
                  }
                />
                <Row label={`Target sampai hari ke-${t.days_closed}`} sub={t.day_weights ? "Memakai bobot harian" : "Dibagi merata"} value={rp(Number(t.expected_to_date))} />
                <Row
                  label={t.gap === null ? "Selisih laju target" : t.status === "on_track" ? "Sesuai laju target" : gap >= 0 ? "Di depan target" : "Tertinggal"}
                  value={t.gap === null ? "Belum tersedia" : rp(Math.abs(gap))}
                  variant="subtotal"
                />
                <Row label="Sisa target" value={money(t.remaining)} />
                <Row label="Proyeksi akhir bulan" sub={`Berdasarkan rata-rata ${isGross ? "gross profit" : "omzet"} ${t.days_closed} hari`} value={t.projection === null ? "—" : rp(Number(t.projection))} />
                <Row
                  label="Order per hari yang diperlukan"
                  sub={t.avg_order === null ? undefined : `Rata-rata per order ${rp(Number(t.avg_order))}`}
                  value={t.orders_per_day_needed === null ? "—" : num(t.orders_per_day_needed)}
                />
              </Panel>
              {t.spend_limit != null ? (
                <Panel pad title="Pagu">
                  <Row label="Pagu iklan bulanan" value={rp(Number(t.spend_limit))} href="/keuangan" />
                  {t.test_limit != null ? <Row label="Pagu dana tes" value={rp(Number(t.test_limit))} /> : null}
                </Panel>
              ) : null}
              <Panel pad title="Riwayat revisi">
                {data.history.map((h) => (
                  <Row
                    key={h.revision}
                    label={`Revisi ${h.revision}`}
                    sub={`${h.changed_by} · ${fmtDateTime(h.changed_at)}${h.reason ? ` · ${h.reason}` : ""}`}
                    value={rp(Number(h.goal))}
                  />
                ))}
              </Panel>
            </div>
            <div className={styles.goal}>
              <GoalCard
                monthLabel={month}
                goal={Number(t.goal)}
                actual={t.actual === null ? null : Number(t.actual)}
                basisLabel={isGross ? "gross profit" : undefined}
                provisional={t.actual_state !== "complete"}
                pct={t.pct}
                canEdit={t.can_edit}
                decorativeEdit
                onEdit={() => setOpen(true)}
              />
            </div>
          </div>
          {data.pnl ? <PnlPanel pnl={data.pnl} target={t} /> : null}
          <TargetDialog open={open} onClose={() => setOpen(false)} target={t} onSaved={reload} />
        </>
      )}
    </>
  );
}
