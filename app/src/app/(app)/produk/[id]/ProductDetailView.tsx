"use client";

import { FlaskConical, Pencil, Plus } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { PageHeader } from "@/components/PageHeader";
import { Button, EmptyState, Notice, Panel, PanelSkeleton, ProductCover, Row, StatusBadge } from "@/components/ui";
import { fmtDate, num, rp } from "@/domain/format";
import { badgeFor, EXPERIMENT_STATUS_LABEL, VERDICT_LABEL } from "@/domain/produk";
import type { ProductDetailResponse } from "@/types/produk";
import { useApi } from "@/features/api";
import { BackLink } from "@/features/BackLink";
import { qs, readPeriod } from "@/features/period";
import { defaultPeriod } from "@/domain/metrics";
import { MetricValue } from "@/features/produk/metric";
import { LoadError, MetaBanner } from "@/features/ui";
import { ExperimentFormDialog } from "../../eksperimen/ExperimentFormDialog";
import { ProductEditDialog } from "./ProductEditDialog";
import styles from "./detail.module.css";

const SALES_LABEL = { inactive: "Belum dijual", active: "Aktif", paused: "Ditunda", retired: "Arsip" } as const;

export function ProductDetailView({ id }: { id: string }) {
  const sp = useSearchParams();
  const { from, to } = readPeriod(sp);
  const { data, error, reload } = useApi<ProductDetailResponse>(`/api/v1/products/${encodeURIComponent(id)}${qs({ from, to })}`, {
    revalidateOn: ["product", "order", "payment", "ad", "source"],
  });
  const [editing, setEditing] = useState(false);
  const [creating, setCreating] = useState(false);
  const p = data?.product;
  const custom = from !== defaultPeriod().from || to !== defaultPeriod().to;
  const canExperiment = data?.permissions.includes("experiments.write") ?? false;
  const badge = p ? badgeFor(p.stage, p.testing) : null;

  return (
    <>
      <MetaBanner meta={data?.sources.meta} />
      <BackLink href={`/produk${custom ? qs({ from, to }) : ""}`} label="Produk & tes" />
      <PageHeader
        title={p?.name ?? "Detail produk"}
        sub={p ? `${p.sku} · ${p.kind || "Produk"}` : undefined}
        actions={
          data?.can_write ? (
            <Button variant="primary" icon={<Pencil size={17} aria-hidden="true" />} onClick={() => setEditing(true)}>
              Ubah produk
            </Button>
          ) : null
        }
      />
      {error ? (
        <LoadError error={error} onRetry={reload} what="detail produk" />
      ) : !data || !p ? (
        <PanelSkeleton height={520} label="Memuat detail produk" />
      ) : (
        <div className={styles.layout}>
          <div className={styles.col}>
            <Panel pad aria-label="Ringkasan produk">
              <div className={styles.top}>
                <span className={styles.cover}>
                  <ProductCover color={p.color} label={/^\d+/.exec(p.name)?.[0]} src={p.image} alt={p.name} />
                  <span className={styles.badges}>
                    {badge ? <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge> : null}
                    {p.testing && p.stage === "active" ? <StatusBadge tone="amber">Tes berjalan</StatusBadge> : null}
                    {p.is_bundle ? <StatusBadge tone="blue">Bundel</StatusBadge> : null}
                  </span>
                </span>
                <small>Revisi {p.revision}</small>
              </div>
              <div className={styles.rows}>
                <Row label="Status jual" value={SALES_LABEL[p.sales_status]} />
                <Row label="Kesiapan" sub={data.checklist_complete ? "Cek kesiapan lengkap" : "Cek kesiapan belum lengkap"} value={p.readiness === "ready" ? "Siap" : "Draf"} />
                <Row label="Harga jual" value={rp(Number(p.price))} />
                <Row label="HPP berlaku" sub={data.cost.simulated ? "Versi dari keuangan (nilai simulasi)" : "Versi dari keuangan"} value={<MetricValue m={p.unit_cost} />} />
                <Row label="Omzet lunas" sub={`${num(p.units)} unit terjual`} value={rp(Number(p.paid_revenue))} href={data.links.orders + (custom ? `&from=${from}&to=${to}&status=paid` : "&status=paid")} />
                <Row label="Belanja iklan" value={<MetricValue m={p.spend} />} href={data.links.ads ?? undefined} />
                <Row label="Kontribusi" sub="Omzet − HPP − biaya transaksi − belanja" value={<MetricValue m={p.contribution} />} variant="subtotal" />
                <Row label="PIC" value={p.owner?.name ?? "Belum ditetapkan"} />
              </div>
            </Panel>

            <Panel pad title="Cek kesiapan" action={<StatusBadge tone={data.checklist_complete ? "green" : "amber"}>{data.checklist_complete ? "Lengkap" : "Belum lengkap"}</StatusBadge>}>
              <ul className={styles.check}>
                {data.checklist.map((c) => (
                  <li key={c.key} data-done={c.done}>
                    <span aria-hidden="true">{c.done ? "✓" : "○"}</span>
                    <span>
                      {c.label}
                      <small>{c.source === "derived" ? "Dihitung dari data" : "Dicentang pemilik"}</small>
                    </span>
                    <StatusBadge tone={c.done ? "green" : "gray"}>{c.done ? "Selesai" : "Belum"}</StatusBadge>
                  </li>
                ))}
              </ul>
              {p.readiness === "ready" && !data.checklist_complete ? (
                <Notice tone="amber">Produk bertanda siap tetapi cek kesiapan belum lengkap. Tinjau butir yang belum selesai.</Notice>
              ) : null}
            </Panel>

            <Panel pad title="Bundel">
              {data.bundle.lines.length === 0 ? (
                <p className={styles.muted}>Bukan bundel. Komposisi bisa diatur lewat Ubah produk.</p>
              ) : (
                <>
                  {data.bundle.lines.map((l) => (
                    <Row key={l.component_id} label={l.name} sub={`${l.quantity} unit per bundel`} value={`× ${l.quantity}`} href={`/produk/${l.component_id}`} />
                  ))}
                  <Row label="HPP komponen (jumlah)" sub="Pembanding. Order bundel dihitung dengan HPP berversi produk bundel ini." value={<MetricValue m={data.bundle.unit_cost} />} variant="subtotal" />
                </>
              )}
              {data.bundle.used_in.length > 0 ? (
                <>
                  <h3 className={styles.sub}>Menjadi komponen bundel</h3>
                  {data.bundle.used_in.map((b) => (
                    <Row key={b.id} label={b.name} value="Bundel" href={`/produk/${b.id}`} />
                  ))}
                </>
              ) : null}
            </Panel>

            <Panel pad title="Riwayat biaya (HPP)">
              {data.cost.versions === null ? (
                <p className={styles.muted}>Riwayat HPP hanya untuk peran dengan akses keuangan.</p>
              ) : data.cost.versions.length === 0 ? (
                <Notice tone="amber">Belum ada versi HPP untuk produk ini. Laba dan kontribusi tampil sebagai sementara sampai keuangan mengisinya.</Notice>
              ) : (
                <>
                  {data.cost.versions.map((v) => (
                    <Row
                      key={v.id}
                      label={`Berlaku ${v.effective_at.slice(0, 10)}`}
                      sub={[v.id === data.cost.current_id ? "Berlaku sekarang" : null, v.zero_confirmed ? "Nol dikonfirmasi" : null, v.reason].filter(Boolean).join(" · ") || undefined}
                      value={rp(Number(v.unit_cost))}
                    />
                  ))}
                  <Notice>Order dihitung dengan HPP yang berlaku pada tanggal bayarnya. Mengubah HPP lewat Keuangan tidak mengubah order yang sudah dibayar sebelum tanggal berlaku.</Notice>
                </>
              )}
            </Panel>
          </div>

          <div className={styles.col}>
            <Panel
              pad
              title="Eksperimen"
              action={
                canExperiment ? (
                  <Button size="small" icon={<Plus size={15} aria-hidden="true" />} onClick={() => setCreating(true)}>
                    Eksperimen baru
                  </Button>
                ) : undefined
              }
            >
              {data.experiments.length === 0 ? (
                <EmptyState icon={<FlaskConical size={26} />} message="Belum ada eksperimen untuk produk ini." />
              ) : (
                data.experiments.map((e) => (
                  <Row
                    key={e.id}
                    label={e.title}
                    sub={`${e.id}${e.starts_on ? ` · mulai ${fmtDate(e.starts_on)}` : ""}`}
                    value={e.verdict ? VERDICT_LABEL[e.verdict] : EXPERIMENT_STATUS_LABEL[e.status]}
                    href={`/eksperimen/${e.id}`}
                  />
                ))
              )}
              {p.testing && p.stage === "active" ? <Notice>Produk tetap aktif selama tes berjalan. Belanja tes termasuk dalam belanja produk, tidak dihitung dua kali.</Notice> : null}
            </Panel>

            <Panel pad title="Order lunas terbaru" action={<small>{data.recent_orders.length} terbaru</small>}>
              {data.recent_orders.length === 0 ? (
                <p className={styles.muted}>Belum ada order lunas pada periode ini.</p>
              ) : (
                data.recent_orders.map((o) => <Row key={o.id} label={o.id} sub={fmtDate(o.date)} value={rp(Number(o.amount))} href={`/data/${o.id}`} />)
              )}
            </Panel>
          </div>

          {data.can_write ? <ProductEditDialog open={editing} onClose={() => setEditing(false)} data={data} onSaved={reload} /> : null}
          {canExperiment ? <ExperimentFormDialog open={creating} onClose={() => setCreating(false)} mode={{ kind: "create", productId: p.id, productName: p.name, adOptions: data.ad_options }} onSaved={reload} /> : null}
        </div>
      )}
    </>
  );
}
