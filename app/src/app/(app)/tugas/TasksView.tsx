"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";
import { PageHeader } from "@/components/PageHeader";
import { Button, EmptyState, Notice, Pager, Panel, Skeleton, StatusBadge, Tabs, pageWindow, useToast } from "@/components/ui";
import { fmtDateTime } from "@/domain/format";
import { useApi } from "@/features/api";
import styles from "@/features/crm/crm.module.css";
import { stageLabel, TASK_KIND_LABEL } from "@/features/crm/labels";
import { mutate } from "@/features/crm/mutate";
import { LoadError } from "@/features/ui";
import type { CrmOptions, TaskList } from "@/types/crm";

const PAGE = 20;
const TABS = [
  { value: "open", label: "Terbuka" },
  { value: "late", label: "Terlambat" },
  { value: "unassigned", label: "Belum ditugaskan" },
  { value: "done", label: "Selesai" },
];

interface BulkResult { changed: number; requested: number; results: { id: string; ok: boolean; error?: string }[] }

export function TasksView({ canWrite }: { canWrite: boolean }) {
  const pathname = usePathname();
  const sp = useSearchParams();
  const rawFilter = sp.get("filter");
  const filter = TABS.some((t) => t.value === rawFilter) ? (rawFilter as string) : "open";
  const scope = sp.get("scope") === "mine" ? "mine" : sp.get("scope") === "all" ? "all" : null;
  const page = Math.max(1, Number.parseInt(sp.get("page") ?? "1", 10) || 1);
  const toast = useToast();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [assignee, setAssignee] = useState("");
  const [bulk, setBulk] = useState<BulkResult | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const params = new URLSearchParams({ filter, limit: String(PAGE), cursor: String((page - 1) * PAGE) });
  if (scope) params.set("scope", scope);
  const { data, error, loading, reload } = useApi<TaskList>(`/api/v1/tasks?${params}`, { revalidateOn: ["contact", "pipeline"] });
  const opts = useApi<CrmOptions>(canWrite ? "/api/v1/crm/options" : null);

  const href = (over: Record<string, string | null>) => {
    const next = new URLSearchParams(sp.toString());
    for (const [k, v] of Object.entries(over)) {
      if (v === null) next.delete(k);
      else next.set(k, v);
    }
    return `${pathname}${next.size ? `?${next}` : ""}`;
  };
  const tabs = useMemo(
    () => TABS.map((t) => ({ ...t, href: href({ filter: t.value === "open" ? null : t.value, page: null }) })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sp, pathname],
  );
  const win = data ? pageWindow(page - 1, PAGE, data.total) : null;
  const effScope = data?.filters.scope ?? scope ?? "mine";

  function toggle(id: string) {
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  }

  async function complete(id: string) {
    setErr(null);
    try {
      await mutate(`/api/v1/tasks/${id}`, "PATCH", { status: "done" });
      toast.show("Tugas ditandai selesai");
      reload();
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  async function assign() {
    setErr(null);
    setBulk(null);
    try {
      const r = await mutate<BulkResult>("/api/v1/tasks/bulk", "POST", { ids: [...selected], assignee_id: assignee || null });
      setBulk(r);
      setSelected(new Set());
      reload();
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  return (
    <>
      <PageHeader title="Tugas CS" sub="Diurutkan menurut tenggat" actions={<Button href="/kontak">Kembali ke kontak</Button>} />
      <div className={styles.toolbar}>
        <Tabs label="Filter tugas" items={tabs} value={filter} />
        <div className={styles.row}>
          <Button size="small" href={href({ scope: "mine", page: null })} variant={effScope === "mine" ? "primary" : "secondary"}>
            Tugas saya
          </Button>
          <Button size="small" href={href({ scope: "all", page: null })} variant={effScope === "all" ? "primary" : "secondary"}>
            Semua tugas
          </Button>
        </div>
      </div>
      {err ? (
        <div style={{ marginBottom: 12 }}>
          <Notice tone="red" live>{err}</Notice>
        </div>
      ) : null}
      {bulk ? (
        <div style={{ marginBottom: 12 }}>
          <Notice tone={bulk.changed === bulk.requested ? "info" : "amber"} live>
            {bulk.changed} dari {bulk.requested} tugas diperbarui.
            {bulk.results.filter((r) => !r.ok).length ? ` Gagal: ${bulk.results.filter((r) => !r.ok).map((r) => r.error).join(", ")}.` : ""}
          </Notice>
        </div>
      ) : null}
      {error ? (
        <LoadError error={error} onRetry={reload} what="daftar tugas" />
      ) : (
        <Panel aria-label="Daftar tugas">
          {canWrite && selected.size > 0 ? (
            <div className={styles.row} style={{ padding: "12px 18px", borderBottom: "1px solid #edf0ee" }}>
              <b>{selected.size} tugas dipilih</b>
              <select className={styles.sel} aria-label="PIC baru" value={assignee} onChange={(e) => setAssignee(e.target.value)}>
                <option value="">Belum ditugaskan</option>
                {opts.data?.users.map((u) => (
                  <option key={u.id} value={u.id}>{u.name}</option>
                ))}
              </select>
              <Button size="small" variant="primary" onClick={() => void assign()}>
                Tetapkan PIC ({selected.size})
              </Button>
            </div>
          ) : null}
          {loading || !data ? (
            <div style={{ padding: 22 }}><Skeleton width="60%" height={16} /></div>
          ) : data.items.length === 0 ? (
            <EmptyState message="Tidak ada tugas pada filter ini." />
          ) : (
            <ul className={styles.list} style={{ padding: "0 18px" }}>
              {data.items.map((t) => (
                <li key={t.id}>
                  <div className={styles.row} style={{ alignItems: "flex-start", flex: 1, minWidth: 0 }}>
                    {canWrite && t.status === "open" ? (
                      <input type="checkbox" aria-label={`Pilih tugas ${t.title}`} checked={selected.has(t.id)} onChange={() => toggle(t.id)} style={{ width: 20, minHeight: 20, marginTop: 3 }} />
                    ) : null}
                    <div style={{ minWidth: 0 }}>
                      <b>{t.title}</b>
                      <small>
                        {t.contact ? <Link href={`/kontak/${t.contact.id}`}>{t.contact.name ?? "Kontak"}</Link> : "—"} · {TASK_KIND_LABEL[t.kind] ?? t.kind}
                        {t.deal_stage ? ` · ${stageLabel(t.deal_stage)}` : ""}
                      </small>
                      <small className={t.late ? styles.late : undefined}>
                        {t.due_at ? `Tenggat ${fmtDateTime(t.due_at)}${t.late ? " (terlambat)" : ""}` : "Tanpa tenggat"} · PIC {t.assignee?.name ?? "belum ditugaskan"}
                      </small>
                    </div>
                  </div>
                  {t.status === "open" && canWrite ? (
                    <Button size="small" onClick={() => void complete(t.id)}>Selesai</Button>
                  ) : (
                    <StatusBadge tone={t.status === "done" ? "green" : "gray"}>{t.status === "done" ? "Selesai" : "Batal"}</StatusBadge>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Panel>
      )}
      {win && data && data.total > 0 ? (
        <Pager from={win.from} to={win.to} total={data.total} hasPrev={page > 1} hasNext={data.next_cursor !== null} prevHref={href({ page: page - 1 > 1 ? String(page - 1) : null })} nextHref={href({ page: String(page + 1) })} />
      ) : null}
    </>
  );
}
