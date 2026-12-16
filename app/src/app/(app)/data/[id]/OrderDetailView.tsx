"use client";

import { PageHeader } from "@/components/PageHeader";
import { Notice, Panel, PanelSkeleton, Row, StatusBadge, orderStatusBadge } from "@/components/ui";
import { fmtDateTime, rp } from "@/domain/format";
import type { OrderDetail } from "@/types/api";
import { useApi } from "@/features/api";
import { BackLink } from "@/features/BackLink";
import { longDateLabel } from "@/features/period";
import { LoadError } from "@/features/ui";

export function OrderDetailView({ id }: { id: string }) {
  const { data, error, reload } = useApi<OrderDetail>(`/api/v1/orders/${encodeURIComponent(id)}`, { revalidateOn: ["order", "payment", "refund", "contact"] });
  const badge = data ? orderStatusBadge(data.order.status) : null;
  return (
    <>
      <BackLink href="/data" label="Penjelajah data" />
      <PageHeader title={`Order ${id}`} actions={badge ? <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge> : null} />
      {error ? (
        <LoadError error={error} onRetry={reload} what="detail order" />
      ) : !data ? (
        <PanelSkeleton height={360} label="Memuat detail order" />
      ) : (
        <Panel pad title="Rincian order">
          <Row label="Tanggal" value={longDateLabel(data.order.date)} />
          <Row
            label="Waktu bayar"
            sub={data.paid_at_note}
            value={data.order.paid_at ? fmtDateTime(data.order.paid_at) : "Belum dibayar"}
          />
          <Row label="Produk" value={data.product.name} sub={data.product.kind} />
          <Row label="Total" value={rp(Number(data.order.amount))} />
          <Row
            label="Pelanggan"
            sub={data.contact?.identity === "masked" ? "Nama disamarkan untuk peran Anda" : undefined}
            value={data.contact?.name ?? "Tidak ditampilkan"}
          />
          <Row
            label="Iklan"
            sub={data.attribution?.campaign_name}
            value={data.attribution?.ad_name ?? "Tanpa atribusi"}
            href={data.attribution ? `/iklan/${data.attribution.ad_id}` : undefined}
          />
          <Notice tone="info">
            {data.order.status === "paid"
              ? "Terhitung satu kali dalam omzet lunas."
              : "Belum masuk omzet. Pastikan status terbaru sebelum mengingatkan pelanggan."}
          </Notice>
        </Panel>
      )}
    </>
  );
}
