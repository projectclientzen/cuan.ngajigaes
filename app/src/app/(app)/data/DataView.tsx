"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef } from "react";
import { PageHeader } from "@/components/PageHeader";
import { Button, DataTable, EmptyState, Pager, SearchInput, StatusBadge, Tabs, orderStatusBadge, pageWindow, type Column } from "@/components/ui";
import { rp } from "@/domain/format";
import type { OrderListResponse, OrderRow } from "@/types/api";
import { useApi } from "@/features/api";
import { PAGE_SIZE } from "@/features/constants";
import { ExportButton } from "@/features/ExportButton";
import { PeriodFilter } from "@/features/PeriodFilter";
import { periodLabel, qs, readPeriod, shortDateLabel } from "@/features/period";
import { useStoredQuery } from "@/features/useStoredQuery";
import { LoadError } from "@/features/ui";
import styles from "./data.module.css";

const STATUSES = ["all", "paid", "pending"] as const;
type Status = (typeof STATUSES)[number];
const TABS = [
  { value: "all", label: "Semua" },
  { value: "paid", label: "Lunas" },
  { value: "pending", label: "Menunggu" },
];

const columns: Column<OrderRow>[] = [
  {
    key: "order",
    header: "Order",
    width: "1fr",
    widths: { 767: "22%" },
    align: "start",
    cell: (o) => (
      <>
        <b>{o.id}</b>
        <small>{shortDateLabel(o.date)}</small>
      </>
    ),
  },
  { key: "cust", header: "Pelanggan", width: "1.4fr", widths: { 767: "1fr" }, align: "start", cell: (o) => o.contact_label ?? "—" },
  { key: "prod", header: "Produk", width: "1.5fr", align: "start", hideBelow: 767, cell: (o) => o.product_name },
  { key: "amt", header: "Nilai", width: "1fr", align: "start", hideBelow: 767, cell: (o) => <b>{rp(Number(o.amount))}</b> },
  {
    key: "status",
    header: "Status",
    width: ".7fr",
    widths: { 767: "24%" },
    align: "start",
    cell: (o) => {
      const b = orderStatusBadge(o.status);
      return <StatusBadge tone={b.tone}>{b.label}</StatusBadge>;
    },
  },
];

export function DataView() {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const { from, to } = readPeriod(sp);
  const rawStatus = sp.get("status");
  const status: Status = (STATUSES as readonly string[]).includes(rawStatus ?? "") ? (rawStatus as Status) : "all";
  const page = Math.max(1, Number.parseInt(sp.get("page") ?? "1", 10) || 1);
  const ad = sp.get("ad") ?? undefined;
  const product = sp.get("product") ?? undefined;
  const { query, draft, setDraft, commit } = useStoredQuery("ngajigaes:data:q");

  // Pencarian baru kembali ke halaman 1.
  const lastQuery = useRef<string | null>(null);
  useEffect(() => {
    if (query === null) return;
    if (lastQuery.current !== null && lastQuery.current !== query && sp.get("page")) {
      const next = new URLSearchParams(sp.toString());
      next.delete("page");
      router.replace(`${pathname}${next.size ? `?${next}` : ""}`, { scroll: false });
    }
    lastQuery.current = query;
  }, [query, sp, router, pathname]);

  const url = query === null ? null : `/api/v1/orders${qs({ from, to, status, ad, product, q: query, limit: PAGE_SIZE, cursor: page > 1 ? (page - 1) * PAGE_SIZE : null })}`;
  const { data, error, loading, reload } = useApi<OrderListResponse>(url, { revalidateOn: ["order", "payment", "refund", "contact", "product"] });

  const href = (over: Record<string, string | null>) => {
    const next = new URLSearchParams(sp.toString());
    for (const [k, v] of Object.entries(over)) {
      if (v === null) next.delete(k);
      else next.set(k, v);
    }
    return `${pathname}${next.size ? `?${next}` : ""}`;
  };

  const tabs = useMemo(
    () => TABS.map((t) => ({ ...t, href: href({ status: t.value === "all" ? null : t.value, page: null }) })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sp, pathname],
  );

  const win = data ? pageWindow(page - 1, PAGE_SIZE, data.total_count) : null;
  const exportFilters: Record<string, string> = { from, to, status };
  if (ad) exportFilters.ad = ad;
  if (product) exportFilters.product = product;
  if (query) exportFilters.q = query;

  return (
    <>
      <PageHeader
        title="Penjelajah data"
        sub={`Transaksi Scalev · ${periodLabel(from, to)}`}
        actions={
          <>
            <PeriodFilter />
            <ExportButton kind="orders" filters={exportFilters} />
          </>
        }
      />
      <div className={styles.toolbar}>
        <Tabs label="Status order" items={tabs} value={status} />
        <SearchInput
          label="Cari order, pelanggan, produk"
          value={draft}
          onChange={setDraft}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              commit(draft);
            }
          }}
        />
      </div>
      {error ? (
        <LoadError error={error} onRetry={reload} what="daftar order" />
      ) : (
        <>
          <p className={styles.summary} aria-live="polite">
            {data ? (
              <>
                <b>{data.total_count.toLocaleString("id-ID")}</b> order · omzet lunas <b>{rp(Number(data.totals.paid_revenue))}</b>
              </>
            ) : (
              "Memuat…"
            )}
          </p>
          <section className={styles.panel} aria-label="Daftar order">
            <DataTable
              chevron={false}
              caption="Daftar order"
              columns={columns}
              rows={data?.rows ?? []}
              getKey={(o) => o.id}
              getHref={(o) => `/data/${o.id}`}
              loading={loading || query === null}
              empty={
                <EmptyState
                  message="Order tidak ditemukan."
                  action={
                    query || status !== "all" ? (
                      <Button
                        onClick={() => {
                          setDraft("");
                          commit("");
                          router.replace(href({ status: null, page: null }), { scroll: false });
                        }}
                      >
                        Atur ulang filter
                      </Button>
                    ) : undefined
                  }
                />
              }
            />
            {win ? (
              <Pager
                {...win}
                prevHref={href({ page: page - 1 > 1 ? String(page - 1) : null })}
                nextHref={href({ page: String(page + 1) })}
              />
            ) : null}
          </section>
        </>
      )}
    </>
  );
}
