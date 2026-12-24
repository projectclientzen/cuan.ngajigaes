"use client";

import { FlaskConical, PackageSearch, RefreshCw } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { PageHeader } from "@/components/PageHeader";
import { Button, DataTable, EmptyState, Notice, Panel, PanelSkeleton, ProductCover, Row, StatusBadge, Tabs, type Column, type TabItem } from "@/components/ui";
import { fmtDate, fmtDateTime, num, rp } from "@/domain/format";
import { badgeFor, EXPERIMENT_STATUS_LABEL } from "@/domain/produk";
import type { Permission } from "@/domain/permissions";
import { PRODUCT_TABS, type ExperimentListResponse, type ProductListResponse, type ProductRow, type ProductTab, type RingkasanKatalog } from "@/types/produk";
import { useApi } from "@/features/api";
import { mutate } from "@/features/crm/mutate";
import { PeriodFilter } from "@/features/PeriodFilter";
import { qs, readPeriod } from "@/features/period";
import { defaultPeriod } from "@/domain/metrics";
import { MetricValue } from "@/features/produk/metric";
import { ProdukExportButton } from "@/features/produk/ProdukExportButton";
import { LoadError, MetaBanner } from "@/features/ui";
import styles from "./produk.module.css";

const TAB_LABEL: Record<ProductTab, string> = { all: "Semua", active: "Aktif", testing: "Diuji", ready: "Siap", paused: "Ditunda", retired: "Arsip" };
const CORE: readonly ProductTab[] = ["all", "active", "testing", "ready"];

function tabOf(raw: string | null): ProductTab {
  return (PRODUCT_TABS as readonly string[]).includes(raw ?? "") ? (raw as ProductTab) : "all";
}

export function ProdukView({ permissions }: { permissions: Permission[] }) {
  const sp = useSearchParams();
  const { from, to } = readPeriod(sp);
  const tab = tabOf(sp.get("tab"));
  const custom = from !== defaultPeriod().from || to !== defaultPeriod().to;
  const kinds = ["product", "order", "payment", "ad", "source"] as const;
  const { data, error, reload } = useApi<ProductListResponse>(`/api/v1/products${qs({ from, to, tab })}`, { revalidateOn: kinds });
  const canExperiments = permissions.includes("experiments.read");
  const exps = useApi<ExperimentListResponse>(canExperiments ? "/api/v1/experiments" : null, { revalidateOn: kinds });
  const canExport = permissions.includes("export.create");
  const [syncNotice, setSyncNotice] = useState<SyncNotice | null>(null);

  const tabs: TabItem[] = PRODUCT_TABS.filter((t) => CORE.includes(t) || (data?.counts[t] ?? 0) > 0 || t === tab).map((t) => ({
    value: t,
    label: TAB_LABEL[t],
    href: `/produk${qs({ tab: t === "all" ? null : t, from: custom ? from : null, to: custom ? to : null })}`,
  }));

  const columns: Column<ProductRow>[] = [
    {
      key: "p",
      header: "Produk",
      width: "2.1fr",
      widths: { 767: "1.7fr" },
      cell: (p) => (
        <span className={styles.prodName}>
          <ProductCover color={p.color} label={/^\d+/.exec(p.name)?.[0]} src={p.image} alt={p.name} />
          <span>
            <b>{p.name}</b>
            <small>{p.kind}</small>
          </span>
        </span>
      ),
    },
    {
      key: "s",
      header: "Status",
      width: ".8fr",
      widths: { 767: ".9fr" },
      align: "end",
      cell: (p) => {
        const b = badgeFor(p.stage, p.testing);
        return (
          <span className={styles.status}>
            <StatusBadge tone={b.tone}>{b.label}</StatusBadge>
            {p.testing && p.stage === "active" ? <small>Tes berjalan</small> : null}
            {p.missing_in_scalev ? <StatusBadge tone="amber">Hilang di Scalev</StatusBadge> : null}
          </span>
        );
      },
    },
    { key: "u", header: "Terjual", width: ".6fr", hideBelow: 767, cell: (p) => num(p.units) },
    { key: "r", header: "Omzet", width: "1fr", widths: { 767: "1.1fr" }, cell: (p) => <b>{rp(Number(p.paid_revenue))}</b> },
    { key: "b", header: "Belanja", width: "1fr", hideBelow: 767, cell: (p) => <MetricValue m={p.spend} /> },
  ];

  const funds = exps.data?.funds;
  const running = exps.data?.rows.filter((r) => r.status === "running" || r.status === "paused" || r.status === "draft") ?? [];

  return (
    <>
      <MetaBanner meta={data?.sources.meta} />
      <PageHeader
        title="Produk & tes"
        sub="Kesiapan produk dan hasil penjualan per judul."
        actions={
          <>
            <PeriodFilter />
            {permissions.includes("settings.write") ? <SinkronScalev onDone={reload} onNotice={setSyncNotice} /> : null}
            {canExport ? <ProdukExportButton path="/api/v1/products/export" filters={{ from, to, tab }} disabled={!data} /> : null}
          </>
        }
      />
      {syncNotice ? (
        <Notice tone={syncNotice.tone} live className={styles.panel}>
          {syncNotice.text}
        </Notice>
      ) : null}
      {data?.catalog_synced_at ? (
        <div className={styles.panel}>
          <Notice>{`Katalog dari Scalev, sinkron terakhir ${fmtDateTime(data.catalog_synced_at)}.`}</Notice>
        </div>
      ) : null}
      <div className={styles.tabs}>
        <Tabs label="Filter produk" items={tabs} value={tab} />
      </div>
      {error ? (
        <LoadError error={error} onRetry={reload} what="katalog produk" />
      ) : !data ? (
        <PanelSkeleton height={420} label="Memuat katalog produk" />
      ) : (
        <>
          <Panel title="Katalog produk" action={<StatusBadge tone="gray">{`${data.total_count} produk`}</StatusBadge>} className={styles.panel}>
            <DataTable
              caption="Katalog produk"
              columns={columns}
              rows={data.rows}
              getKey={(r) => r.id}
              getHref={(r) => `/produk/${r.id}${custom ? qs({ from, to }) : ""}`}
              empty={<EmptyState icon={<PackageSearch size={28} />} message={tab === "all" ? "Belum ada produk pada toko ini." : `Tidak ada produk berstatus ${TAB_LABEL[tab].toLowerCase()}.`} />}
            />
          </Panel>

          {data.unmapped && data.unmapped.variants > 0 ? (
            <Panel title="SKU Scalev belum terpetakan" action={<StatusBadge tone="amber">{`${data.unmapped.variants} varian`}</StatusBadge>} pad className={styles.panel}>
              <UnmappedPanel summary={data.unmapped} />
            </Panel>
          ) : null}

          {canExperiments && exps.data ? (
            <Panel
              title="Eksperimen"
              pad
              className={styles.panel}
              action={funds ? <StatusBadge tone="gray">{`Dana tersedia ${rp(Number(funds.available))}`}</StatusBadge> : undefined}
            >
              {funds ? (
                <Notice>
                  {`Dana tes terikat ${rp(Number(funds.reserved))} dari pagu ${rp(Number(funds.budget))}. Belanja materi tes sudah termasuk dalam belanja produk, tidak dihitung dua kali.`}
                </Notice>
              ) : null}
              <div className={styles.expList}>
                {running.length === 0 ? (
                  <EmptyState icon={<FlaskConical size={28} />} message="Belum ada eksperimen terbuka." />
                ) : (
                  running.map((e) => (
                    <Row
                      key={e.id}
                      label={e.title}
                      sub={`${e.id} · ${e.product_name} · ${EXPERIMENT_STATUS_LABEL[e.status]} · pagu ${rp(Number(e.spend_cap))}`}
                      value={<span className={styles.nw}>{e.spent.value === null ? "—" : rp(Number(e.spent.value))}</span>}
                      href={`/eksperimen/${e.id}`}
                    />
                  ))
                )}
              </div>
            </Panel>
          ) : null}
        </>
      )}
    </>
  );
}

function UnmappedPanel({ summary }: { summary: NonNullable<ProductListResponse["unmapped"]> }) {
  const { data } = useApi<import("@/types/produk").UnmappedResponse>("/api/v1/products/unmapped", { revalidateOn: ["order", "product"] });
  return (
    <>
      <Notice tone="amber">
        {`${summary.lines} baris item senilai ${rp(Number(summary.value))} belum punya produk, jadi belum masuk omzet per produk, HPP maupun filter tes. Pada periode ini omzet lunas ${rp(Number(summary.paid_revenue))} dari order tersebut hanya ada di omzet toko.`}
      </Notice>
      <div className={styles.expList}>
        {data?.rows.map((r) => (
          <Row
            key={r.variant_id ?? "tanpa-id"}
            label={r.variant_id ?? "Tanpa ID varian"}
            sub={`${r.orders} order · ${r.quantity} unit · ${fmtDate(r.first_seen)} s.d. ${fmtDate(r.last_seen)}`}
            value={<span className={styles.nw}>{rp(Number(r.value))}</span>}
          />
        ))}
      </div>
    </>
  );
}

interface SyncNotice {
  tone: "info" | "red";
  text: string;
}

function ringkas(r: RingkasanKatalog): string {
  const lain = [
    r.tidak_cocok ? `${r.tidak_cocok} pemetaan manual tidak ada di Scalev` : "",
    r.bentrok ? `${r.bentrok} varian dilewati karena produknya sudah dipetakan` : "",
    r.tanpa_harga ? `${r.tanpa_harga} tanpa harga` : "",
    r.fisik ? `${r.fisik} bertipe fisik` : "",
  ].filter(Boolean);
  const sumber = r.simulasi ? " Sumber: katalog contoh (simulasi)." : "";
  const simpan = r.disimpan ? "" : " Mode demo: tidak ada yang disimpan.";
  return `${r.varian} varian diperiksa: ${r.baru} baru, ${r.berubah} berubah, ${r.hilang} hilang.${lain.length ? ` ${lain.join(", ")}.` : ""}${sumber}${simpan}`;
}

function SinkronScalev({ onDone, onNotice }: { onDone: () => void; onNotice: (n: SyncNotice | null) => void }) {
  const [busy, setBusy] = useState(false);

  async function sinkron() {
    setBusy(true);
    onNotice(null);
    try {
      const r = await mutate<RingkasanKatalog>("/api/v1/products/sync", "POST", {});
      onNotice({ tone: "info", text: ringkas(r) });
      if (r.disimpan) onDone();
    } catch (e) {
      onNotice({ tone: "red", text: e instanceof Error ? e.message : "Sinkron gagal. Coba lagi." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Button icon={<RefreshCw size={15} aria-hidden="true" />} onClick={sinkron} disabled={busy}>
      {busy ? "Menyinkron…" : "Sinkron dari Scalev"}
    </Button>
  );
}
