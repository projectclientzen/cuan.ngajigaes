"use client";

import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { useApi } from "@/features/api";
import { Panel, Skeleton } from "@/components/ui";
import { LoadError } from "@/features/ui";
import type { PipelineDetail, PipelineList } from "@/types/crm";
import { Editor } from "./Editor";

/** Memuat detail alur. Editor dipasang ulang (key) tiap pemuatan, sehingga keadaan lokal selalu berasal dari server. */
export function EditorShell({ id, canEdit, canActivate }: { id: string; canEdit: boolean; canActivate: boolean }) {
  const { data, error, loading, reload } = useApi<PipelineDetail>(`/api/v1/pipelines/${id}`);
  const list = useApi<PipelineList>("/api/v1/pipelines");
  const back = (
    <p style={{ marginBottom: 14 }}>
      <Link href="/pipeline" style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
        <ArrowLeft size={15} aria-hidden="true" /> Kembali ke daftar alur
      </Link>
    </p>
  );
  if (error) return <>{back}<LoadError error={error} onRetry={reload} what="alur ini" /></>;
  if (loading || !data) return <>{back}<Panel pad aria-label="Memuat editor"><Skeleton width="40%" height={22} /><div style={{ height: 14 }} /><Skeleton width="100%" height={240} /></Panel></>;
  const key = `${data.draft?.id ?? data.active?.id ?? "x"}:${data.draft?.revision ?? 0}:${data.versions.length}:${data.pipeline.status}`;
  return <Editor key={key} id={id} initial={data} list={list.data} canEdit={canEdit} canActivate={canActivate} reload={reload} />;
}
