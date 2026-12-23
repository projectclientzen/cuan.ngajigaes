"use client";

import { SquarePen } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { PageHeader } from "@/components/PageHeader";
import { Button, EvaluationBadge, Notice, Panel, PanelSkeleton, Row, SuggestionBadge } from "@/components/ui";
import { mult, num, pct, rp } from "@/domain/format";
import type { AdDetailResponse, DecisionRecord } from "@/types/api";
import { useApi } from "@/features/api";
import { BackLink } from "@/features/BackLink";
import { periodLabel, qs, readPeriod, shortDateLabel } from "@/features/period";
import { defaultPeriod } from "@/domain/metrics";
import { LoadError, MetaBanner } from "@/features/ui";
import { SuggestionPanel } from "@/features/ads/SuggestionPanel";
import { CHOICE_LABEL, DecisionDialog } from "./DecisionDialog";
import styles from "./ad.module.css";

export function AdDetailView({ id }: { id: string }) {
  const sp = useSearchParams();
  const { from, to } = readPeriod(sp);
  const { data, error, reload } = useApi<AdDetailResponse>(`/api/v1/ads/insights/${encodeURIComponent(id)}${qs({ from, to })}`, { revalidateOn: ["ad", "decision", "source", "order", "payment"] });
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState<DecisionRecord | null>(null);
  const back = `/iklan${from === defaultPeriod().from && to === defaultPeriod().to ? "" : qs({ from, to })}`;

  const r = data?.row;
  const held = data ? !data.recommendations.enabled : false;
  const canWrite = data?.permissions.includes("decisions.write") ?? false;
  const decision = saved ?? data?.latest_decision ?? null;
  const why = held ? "Data Meta tertunda. Keputusan iklan ditahan sampai sinkronisasi selesai." : !canWrite ? "Peran Anda tidak dapat mencatat keputusan iklan." : null;

  return (
    <>
      <MetaBanner meta={data?.sources.meta} />
      <BackLink href={back} label="Performa iklan" />
      <PageHeader title={r?.name ?? `Iklan ${id}`} sub={r ? `${r.campaign} / ${data?.audience ?? ""}` : undefined} />
      {error ? (
        <LoadError error={error} onRetry={reload} what="detail iklan" />
      ) : !data || !r ? (
        <PanelSkeleton height={520} label="Memuat detail iklan" />
      ) : (
        <div className={styles.layout}>
          <Panel pad aria-label="Metrik iklan">
            <div className={styles.top}>
              {r.suggestion ? <SuggestionBadge action={r.suggestion.action} /> : <EvaluationBadge evaluation={r.evaluation} />}
              <small>Meta Ads · {r.id}</small>
            </div>
            <div className={styles.rows}>
              {held ? (
                <Notice tone="amber">Data Meta tertunda. Evaluasi ditahan sampai sinkronisasi selesai.</Notice>
              ) : r.suggestion ? null : (
                <Notice tone={r.evaluation === "fatigue" ? "amber" : "info"}>
                  {r.note ?? (r.paid_orders ? "Tinjau angka ini sebelum menentukan langkah selanjutnya." : "Belanja tetap tercatat walau belum ada order teratribusi.")}
                </Notice>
              )}
            </div>
            <Row label="Belanja" value={rp(Number(r.spend))} />
            <Row label="Impresi" value={num(r.impressions)} />
            <Row label="Jangkauan" sub={data.reach_note ?? "Tidak ada data rentang ini"} value={data.reach === null ? "—" : num(data.reach)} />
            <Row label="Klik tautan" value={num(r.link_clicks)} />
            <Row label="CTR tautan" sub={data.previous?.ctr != null ? `Sebelumnya ${pct(data.previous.ctr, 2)}` : undefined} value={r.ctr === null ? "—" : pct(r.ctr, 2)} />
            <Row label="CPC / CPM" value={r.cpc === null || r.cpm === null ? "—" : `${rp(Number(r.cpc))} / ${rp(Number(r.cpm))}`} />
            <Row
              label="Frekuensi"
              sub={r.frequency === null ? "Tidak ada data rentang ini" : `Periode ${periodLabel(from, to).replace(" 2026", "").replace(" – ", "–")}`}
              value={r.frequency === null ? "—" : mult(r.frequency)}
            />
            <Row label="Order lunas" value={num(r.paid_orders)} href={`/data${qs({ status: "paid", ad: r.id, from, to })}`} />
            <Row label="CPA paid" value={r.cpa === null ? "—" : rp(Number(r.cpa))} />
            <Row label="ROAS internal" value={r.roas === null ? "—" : mult(r.roas)} />
            {decision ? (
              <Notice>
                {`Keputusan tersimpan · ${CHOICE_LABEL[decision.choice]}${decision.applied ? " · sudah dilaksanakan manual" : ""} · ${decision.reason}`}
              </Notice>
            ) : null}
            <div className={styles.decide}>
              <Button variant="primary" wide icon={<SquarePen size={17} aria-hidden="true" />} disabled={why !== null} aria-describedby={why ? "ad-why" : undefined} onClick={() => setOpen(true)}>
                Catat keputusan
              </Button>
              <small id={why ? "ad-why" : undefined}>{why ?? "Catatan internal. Tidak mengubah iklan di Meta."}</small>
            </div>
          </Panel>

          {r.suggestion ? <SuggestionPanel s={r.suggestion} /> : null}
          <Panel pad title="Order teratribusi" action={<small>{data.orders_total} order lunas</small>}>
            {data.orders.length === 0 ? (
              <p>Belum ada order lunas teratribusi pada periode ini. Belanja tetap tercatat.</p>
            ) : (
              data.orders.slice(0, 10).map((o) => (
                <Row key={o.id} label={o.product_name} sub={`${o.id} · ${shortDateLabel(o.date)}`} value={rp(Number(o.amount))} href={`/data/${o.id}`} />
              ))
            )}
            {data.orders_total > 10 ? (
              <div className={styles.orderMeta}>
                <Button variant="link" href={`/data${qs({ status: "paid", ad: r.id, from, to })}`}>
                  Lihat semua {data.orders_total} order
                </Button>
              </div>
            ) : null}
          </Panel>
          <DecisionDialog open={open} onClose={() => setOpen(false)} adId={r.id} adName={r.name} today={data.as_of.slice(0, 10)} suggestion={r.suggestion ?? null} pics={data.decision_pics ?? []} onSaved={(d) => setSaved(d)} />
        </div>
      )}
    </>
  );
}
