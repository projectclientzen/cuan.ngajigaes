import { ArrowDownRight, ArrowUpRight, CircleDashed, Clock, Minus } from "lucide-react";
import Link from "next/link";
import type { CSSProperties, ReactNode } from "react";
import { type PointInfo, type PointStatus } from "@/domain/data-status";
import type { DataState } from "@/types/api";
import { Sparkline } from "../Sparkline/Sparkline";
import { StatusBadge } from "../StatusBadge/StatusBadge";
import { VisuallyHidden } from "../VisuallyHidden/VisuallyHidden";
import { changeView, valueSize, type MetricKind } from "./metric";
import styles from "./MetricCard.module.css";

export interface MetricCardProps {
  label: string;
  /** Ikon 17 px, mis. <Wallet size={17} aria-hidden />. */
  icon: ReactNode;
  /** Warna ikon dan grafik mini (hex). */
  hue: string;
  /** Nilai sudah diformat ("Rp52.007.000"). null = belum tersedia. */
  value: string | null;
  state?: DataState;
  /** Angka pendamping di bawah nilai, mis. "ROAS 4,09×". */
  sub?: string;
  /** Persen perubahan vs periode sebelumnya. null = belum bisa dibandingkan. */
  delta?: number | null;
  /** "cost": kenaikan ditampilkan kuning (belanja). */
  kind?: MetricKind;
  /** Alasan singkat bila belum tersedia / sementara. */
  reason?: string;
  /** Deret nilai untuk grafik mini. */
  spark?: readonly (number | null)[];
  /** F16: status tiap titik spark (sejajar). Titik sementara/parsial digambar putus-putus dan dijelaskan lewat teks. */
  sparkInfo?: readonly (PointInfo | undefined)[];
  href?: string;
  onClick?: () => void;
  className?: string;
}

/** Kartu KPI. Seluruh kartu adalah tautan/tombol bila href/onClick diberikan. */
export function MetricCard({
  label,
  icon,
  hue,
  value,
  sub,
  state = "complete",
  delta,
  kind = "benefit",
  reason,
  spark,
  sparkInfo,
  href,
  onClick,
  className,
}: MetricCardProps) {
  const sparkStatus: PointStatus[] | undefined = sparkInfo?.map((x) => x?.status ?? "final");
  const nonFinal = sparkInfo?.filter((x): x is PointInfo => !!x && x.status !== "final") ?? [];
  const worst: PointStatus | null = nonFinal.some((x) => x.status === "partial") ? "partial" : nonFinal.length > 0 ? "provisional" : null;
  const unavailable = value == null || state === "unavailable";
  const size = value ? valueSize(value) : "md";
  const cls = [styles.card, styles[size], unavailable ? styles.unavailable : "", className ?? ""].filter(Boolean).join(" ");
  const interactive = Boolean(href || onClick);
  const content = (
    <>
      <span className={styles.label}>
        <i className={styles.icon} aria-hidden="true">
          {icon}
        </i>
        <span className={styles.labelText}>{label}</span>
        {interactive ? <ArrowUpRight size={15} className={styles.arrow} aria-hidden="true" /> : null}
      </span>
      <span className={styles.value}>{unavailable ? "Belum tersedia" : value}</span>
      {sub ? <span className={styles.sub}>{sub}</span> : null}
      <span className={styles.foot}>
        <Foot state={state} unavailable={unavailable} delta={delta} kind={kind} reason={reason} />
        {!unavailable ? <Sparkline values={spark ?? []} status={sparkStatus} color={hue} /> : null}
        {!unavailable && worst ? (
          <VisuallyHidden>
            . Grafik mini: {nonFinal.length} hari belum final, {nonFinal[nonFinal.length - 1]!.reason.toLowerCase()}.
          </VisuallyHidden>
        ) : null}
      </span>
    </>
  );
  const style = { "--hue": hue } as CSSProperties;
  if (href) {
    return (
      <Link href={href} className={cls} style={style} data-state={state}>
        {content}
      </Link>
    );
  }
  if (onClick) {
    return (
      <button type="button" className={cls} style={style} data-state={state} onClick={onClick}>
        {content}
      </button>
    );
  }
  return (
    <div className={cls} style={style} data-state={state}>
      {content}
    </div>
  );
}

function Foot({
  state,
  unavailable,
  delta,
  kind,
  reason,
}: {
  state: DataState;
  unavailable: boolean;
  delta?: number | null;
  kind: MetricKind;
  reason?: string;
}) {
  if (unavailable) {
    return <StatusBadge tone="gray">{reason ?? "Menunggu data"}</StatusBadge>;
  }
  if (state === "stale") {
    return (
      <StatusBadge tone="amber" icon={<Clock size={12} aria-hidden="true" />}>
        Sementara
        <VisuallyHidden>. {reason ?? "Sumber data tertunda, nilai terakhir yang diketahui"}</VisuallyHidden>
      </StatusBadge>
    );
  }
  if (state === "incomplete" || state === "partial") {
    return (
      <StatusBadge tone="amber" icon={<CircleDashed size={12} aria-hidden="true" />}>
        Sementara
        <VisuallyHidden>. {reason ?? "Sebagian komponen belum lengkap"}</VisuallyHidden>
      </StatusBadge>
    );
  }
  if (delta == null) {
    return <StatusBadge tone="gray">Belum bisa dibandingkan</StatusBadge>;
  }
  const v = changeView(delta, kind);
  const Icon = v.direction === "up" ? ArrowUpRight : v.direction === "down" ? ArrowDownRight : Minus;
  return (
    <StatusBadge tone={v.tone} icon={<Icon size={13} aria-hidden="true" />}>
      <VisuallyHidden>{v.verb} </VisuallyHidden>
      {v.text}
      <VisuallyHidden> dibanding periode sebelumnya</VisuallyHidden>
    </StatusBadge>
  );
}
