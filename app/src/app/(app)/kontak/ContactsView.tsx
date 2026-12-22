"use client";

import { ListChecks, Upload } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { PageHeader } from "@/components/PageHeader";
import { Button, DataTable, EmptyState, Pager, SearchInput, StatusBadge, Tabs, pageWindow, type Column } from "@/components/ui";
import { rp } from "@/domain/format";
import { useApi } from "@/features/api";
import { CONSENT_LABEL, consentTone } from "@/features/crm/labels";
import styles from "@/features/crm/crm.module.css";
import { TagImportDialog } from "@/features/crm/TagImportDialog";
import { LoadError } from "@/features/ui";
import { useStoredQuery } from "@/features/useStoredQuery";
import type { ContactList, ContactRow } from "@/types/crm";

const PAGE = 10;
const TABS = [
  { value: "all", label: "Semua" },
  { value: "active", label: "Izin aktif" },
  { value: "inactive", label: "Nonaktif" },
];

const columns: Column<ContactRow>[] = [
  {
    key: "name",
    header: "Pelanggan",
    width: "1.6fr",
    widths: { 767: "1fr" },
    align: "start",
    cell: (c) => (
      <span className={styles.person}>
        <span className={styles.avatar} aria-hidden="true">
          {c.initials}
        </span>
        <span className={styles.name}>{c.name ?? "Disembunyikan"}</span>
      </span>
    ),
  },
  { key: "orders", header: "Order lunas", width: ".7fr", align: "start", hideBelow: 767, cell: (c) => c.paid_orders },
  { key: "spent", header: "Total belanja", width: "1fr", align: "start", hideBelow: 767, cell: (c) => <b>{rp(Number(c.total_spent))}</b> },
  {
    key: "consent",
    header: "Izin promosi",
    width: ".8fr",
    widths: { 767: "28%" },
    align: "start",
    cell: (c) => <StatusBadge tone={consentTone(c.marketing_consent)}>{CONSENT_LABEL[c.marketing_consent]}</StatusBadge>,
  },
];

export function ContactsView({ canWrite }: { canWrite: boolean }) {
  const [importing, setImporting] = useState(false);
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const rawTab = sp.get("tab");
  const tab = TABS.some((t) => t.value === rawTab) ? (rawTab as string) : "all";
  const page = Math.max(1, Number.parseInt(sp.get("page") ?? "1", 10) || 1);
  const { query, draft, setDraft, commit } = useStoredQuery("ngajigaes:kontak:q");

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

  const params = new URLSearchParams({ tab, limit: String(PAGE), cursor: String((page - 1) * PAGE) });
  if (query) params.set("q", query);
  const url = query === null ? null : `/api/v1/contacts?${params}`;
  const { data, error, loading, reload } = useApi<ContactList>(url, { revalidateOn: ["contact", "order", "payment"] });

  const href = (over: Record<string, string | null>) => {
    const next = new URLSearchParams(sp.toString());
    for (const [k, v] of Object.entries(over)) {
      if (v === null) next.delete(k);
      else next.set(k, v);
    }
    return `${pathname}${next.size ? `?${next}` : ""}`;
  };
  const tabs = useMemo(
    () => TABS.map((t) => ({ ...t, href: href({ tab: t.value === "all" ? null : t.value, page: null }) })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sp, pathname],
  );
  const win = data ? pageWindow(page - 1, PAGE, data.total) : null;

  return (
    <>
      <PageHeader
        title="Kontak"
        sub="Riwayat pelanggan, kepemilikan produk dan izin komunikasi"
        actions={
          <>
            {canWrite ? (
              <Button icon={<Upload size={16} aria-hidden="true" />} onClick={() => setImporting(true)}>
                Impor tag
              </Button>
            ) : null}
            <Button variant="primary" href="/tugas" icon={<ListChecks size={16} aria-hidden="true" />}>
              Tugas CS
            </Button>
          </>
        }
      />
      <div className={styles.toolbar}>
        <Tabs label="Status izin" items={tabs} value={tab} />
        <SearchInput
          label="Cari nama atau ID order"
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
        <LoadError error={error} onRetry={reload} what="daftar kontak" />
      ) : (
        <>
          <DataTable
            caption="Daftar kontak"
            columns={columns}
            rows={data?.items ?? []}
            getKey={(c) => c.id}
            getHref={(c) => `/kontak/${c.id}`}
            loading={loading}
            empty={<EmptyState message={query ? "Tidak ada kontak yang cocok dengan pencarian." : "Belum ada kontak pada filter ini."} />}
          />
          {win && data && data.total > 0 ? (
            <Pager
              from={win.from}
              to={win.to}
              total={data.total}
              hasPrev={page > 1}
              hasNext={data.next_cursor !== null}
              prevHref={href({ page: page - 1 > 1 ? String(page - 1) : null })}
              nextHref={href({ page: String(page + 1) })}
            />
          ) : null}
        </>
      )}
      {canWrite ? <TagImportDialog open={importing} onClose={() => setImporting(false)} onApplied={reload} /> : null}
    </>
  );
}
