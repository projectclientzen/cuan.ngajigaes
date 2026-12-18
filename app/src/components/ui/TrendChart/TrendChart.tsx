"use client";

import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { POINT_STATUS_LABEL, statusNotes, type PointStatus } from "@/domain/data-status";
import { smoothPath, isNum, type Pt } from "../Sparkline/curve";
import { VisuallyHidden } from "../VisuallyHidden/VisuallyHidden";
import {
  formatAxis,
  formatPointValue,
  longDate,
  niceScale,
  shortDate,
  tickPlan,
  tickStepFor,
  visibleTicks,
  isNonFinal,
  statusBlocks,
  styledSegments,
  toRuns,
  yPercent,
  type ChartFormat,
  type TrendPoint,
} from "./chartMath";
import styles from "./TrendChart.module.css";

export interface TrendChartProps {
  points: readonly TrendPoint[];
  format?: ChartFormat;
  /** Nama metrik untuk label aksesibel dan tabel, mis. "omzet lunas". */
  metricLabel: string;
  currentLabel?: string;
  previousLabel?: string;
  className?: string;
}

const W = 600;
const H = 178;
const CUR = "#008164";
const PREV = "#a8b9bf";

/** Grafik garis periode ini vs sebelumnya dengan skala bersama, tooltip dua tanggal, dan alternatif tabel. */
export function TrendChart({
  points,
  format = "money",
  metricLabel,
  currentLabel = "Periode ini",
  previousLabel = "Periode sebelumnya",
  className,
}: TrendChartProps) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const [showTable, setShowTable] = useState(false);
  const n = points.length;
  const kinds = new Set<PointStatus>(points.map((p) => p.info?.status ?? "final"));
  const notes = statusNotes(points.map((p) => ({ date: p.date, info: p.info })));
  return (
    <div className={[styles.root, className ?? ""].filter(Boolean).join(" ")}>
      <div className={styles.legendRow}>
        <div className={styles.legend}>
          <span className={styles.legendItem}>
            <i className={styles.swatch} aria-hidden="true" />
            {currentLabel}
          </span>
          <span className={styles.legendItem}>
            <i className={`${styles.swatch} ${styles.swatchPrev}`} aria-hidden="true" />
            {previousLabel}
          </span>
          {kinds.has("provisional") ? (
            <span className={styles.legendItem}>
              <i className={`${styles.swatch} ${styles.swatchProv}`} aria-hidden="true" />
              Sementara
            </span>
          ) : null}
          {kinds.has("partial") ? (
            <span className={styles.legendItem}>
              <i className={`${styles.swatch} ${styles.swatchPart}`} aria-hidden="true" />
              Parsial
            </span>
          ) : null}
        </div>
        {n > 0 ? (
          <button
            type="button"
            className={styles.toggle}
            aria-expanded={showTable}
            aria-controls={`${uid}-view`}
            onClick={() => setShowTable((v) => !v)}
          >
            {showTable ? "Lihat grafik" : "Lihat tabel"}
          </button>
        ) : null}
      </div>
      <div id={`${uid}-view`}>
        {n === 0 ? (
          <p className={styles.empty}>Belum ada data pada periode ini.</p>
        ) : showTable ? (
          <TrendTable points={points} format={format} metricLabel={metricLabel} currentLabel={currentLabel} previousLabel={previousLabel} />
        ) : n === 1 ? (
          <PairBars point={points[0] as TrendPoint} format={format} currentLabel={currentLabel} previousLabel={previousLabel} />
        ) : (
          <Plot uid={uid} points={points} format={format} metricLabel={metricLabel} currentLabel={currentLabel} previousLabel={previousLabel} />
        )}
      </div>
      {notes.length > 0 ? (
        <p className={styles.statusNote} role="note" data-testid="chart-status-note">
          {notes.join(". ")}.
        </p>
      ) : null}
    </div>
  );
}

function Plot({
  uid,
  points,
  format,
  metricLabel,
  currentLabel,
  previousLabel,
}: {
  uid: string;
  points: readonly TrendPoint[];
  format: ChartFormat;
  metricLabel: string;
  currentLabel: string;
  previousLabel: string;
}) {
  const n = points.length;
  const [active, setActive] = useState<number | null>(null);
  const plotRef = useRef<HTMLDivElement>(null);
  const btns = useRef<(HTMLButtonElement | null)[]>([]);
  const cur = useMemo(() => points.map((p) => p.value), [points]);
  const prev = useMemo(() => points.map((p) => p.previousValue), [points]);
  const scale = useMemo(() => niceScale([...cur, ...prev], format), [cur, prev, format]);
  const { min, max } = scale;
  const dx = W / (n - 1);
  const yOf = (v: number) => (H * (max - v)) / (max - min);
  const y0 = Math.min(H, Math.max(0, yOf(0)));
  const [width, setWidth] = useState(0);
  const ticks = useMemo(() => {
    if (!width) return tickPlan(n);
    const v = visibleTicks(n, tickStepFor(n, width));
    return { wide: v, narrow: v };
  }, [n, width]);
  useEffect(() => {
    const el = plotRef.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const curRuns = toRuns(cur);
  const prevRuns = toRuns(prev);
  const status = useMemo(() => points.map((p) => p.info?.status ?? ("final" as PointStatus)), [points]);
  const blocks = useMemo(() => statusBlocks(status), [status]);
  const toPts = (vals: (number | null)[], s: number, e: number): Pt[] =>
    vals.slice(s, e + 1).map((v, k) => [(s + k) * dx, yOf(v as number)] as Pt);

  const lastIdx = (() => {
    for (let i = n - 1; i >= 0; i--) if (isNum(cur[i])) return i;
    return n - 1;
  })();
  const tabbable = active ?? lastIdx;

  useEffect(() => {
    if (active == null) return;
    const off = (e: PointerEvent) => {
      if (!plotRef.current?.contains(e.target as Node)) setActive(null);
    };
    document.addEventListener("pointerdown", off);
    return () => document.removeEventListener("pointerdown", off);
  }, [active]);

  function onKey(e: KeyboardEvent<HTMLButtonElement>, i: number) {
    let j = i;
    if (e.key === "ArrowRight") j = Math.min(n - 1, i + 1);
    else if (e.key === "ArrowLeft") j = Math.max(0, i - 1);
    else if (e.key === "Home") j = 0;
    else if (e.key === "End") j = n - 1;
    else if (e.key === "Escape") {
      setActive(null);
      return;
    } else return;
    e.preventDefault();
    btns.current[j]?.focus();
  }

  return (
    <div className={styles.chart}>
      <div ref={plotRef} className={styles.plot} role="group" aria-label={`Grafik tren ${metricLabel}`}>
        {scale.values.map((v, i) => (
          <div
            key={v}
            className={`${styles.gridline} ${v === 0 && min < 0 ? styles.zero : ""}`}
            style={{ top: `${20 * (5 - i)}%` }}
            aria-hidden="true"
          >
            <span>{formatAxis(v, format)}</span>
          </div>
        ))}
        {blocks.map((b) => (
          <div
            key={`b${b.start}`}
            className={`${styles.band} ${b.status === "partial" ? styles.bandPartial : styles.bandProv}`}
            style={{ left: `${(100 * Math.max(0, b.start - 0.5)) / (n - 1)}%`, width: `${(100 * (Math.min(n - 1, b.end + 0.5) - Math.max(0, b.start - 0.5))) / (n - 1)}%` }}
            aria-hidden="true"
          />
        ))}
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true" focusable="false">
          <defs>
            <linearGradient id={`${uid}-fill`} x2="0" y2="1">
              <stop stopColor="#0c9870" stopOpacity=".21" />
              <stop offset="1" stopColor="#0c9870" stopOpacity=".01" />
            </linearGradient>
          </defs>
          {curRuns
            .filter((r) => r.end > r.start)
            .map((r) => {
              const pts = toPts(cur, r.start, r.end);
              const d = smoothPath(pts);
              const last = pts[pts.length - 1] as Pt;
              const first = pts[0] as Pt;
              return <path key={`a${r.start}`} d={`${d} L${last[0]} ${y0} L${first[0]} ${y0} Z`} fill={`url(#${uid}-fill)`} />;
            })}
          {prevRuns
            .filter((r) => r.end > r.start)
            .map((r) => (
              <path
                key={`p${r.start}`}
                d={smoothPath(toPts(prev, r.start, r.end))}
                fill="none"
                stroke={PREV}
                strokeDasharray="6 5"
                strokeWidth="2"
                vectorEffect="non-scaling-stroke"
              />
            ))}
          {curRuns
            .filter((r) => r.end > r.start)
            .flatMap((r) => styledSegments(r, status))
            .map((g) => (
              <path
                key={`c${g.start}-${g.style}`}
                d={smoothPath(toPts(cur, g.start, g.end))}
                fill="none"
                stroke={CUR}
                strokeWidth="2.7"
                strokeLinejoin="round"
                strokeLinecap={g.style === "final" ? "round" : "butt"}
                strokeDasharray={g.style === "provisional" ? "7 5" : g.style === "partial" ? "2 5" : undefined}
                vectorEffect="non-scaling-stroke"
              />
            ))}
        </svg>
        {points.map((p, i) => {
          const v = p.value;
          const isActive = active === i;
          const solo = isNum(v) && curRuns.some((r) => r.start === i && r.end === i);
          const style = {
            left: `${(100 * i) / (n - 1)}%`,
            width: `${95 / n}%`,
            "--y": `${isNum(v) ? yPercent(v, min, max) : 50}%`,
          } as CSSProperties;
          return (
            <button
              key={p.date}
              ref={(el) => {
                btns.current[i] = el;
              }}
              type="button"
              className={[styles.point, isActive ? styles.active : "", i === lastIdx ? styles.last : "", solo ? styles.solo : "", isNonFinal(p) ? styles.nonfinal : ""]
                .filter(Boolean)
                .join(" ")}
              style={style}
              tabIndex={i === tabbable ? 0 : -1}
              aria-label={`${shortDate(p.date)}, ${formatPointValue(v, format)}${isNonFinal(p) ? ` (data ${POINT_STATUS_LABEL[p.info!.status].toLowerCase()}: ${p.info!.reason})` : ""}. ${shortDate(p.previousDate)} periode sebelumnya, ${formatPointValue(p.previousValue, format)}`}
              onMouseEnter={() => setActive(i)}
              onMouseLeave={(e) => {
                if (document.activeElement !== e.currentTarget) setActive(null);
              }}
              onFocus={() => setActive(i)}
              onBlur={() => setActive(null)}
              onClick={() => setActive(i)}
              onKeyDown={(e) => onKey(e, i)}
            >
              {isNum(v) ? <i aria-hidden="true" /> : null}
              {isActive ? (
                <span className={`${styles.tooltip} ${i / n > 0.6 ? styles.flip : ""}`} aria-hidden="true">
                  <span className={styles.tipRow}>
                    <i className={styles.tipDot} />
                    <b>
                      {shortDate(p.date)} · {formatPointValue(v, format)}
                    </b>
                  </span>
                  <span className={styles.tipRow}>
                    <i className={`${styles.tipDot} ${styles.tipPrev}`} />
                    <span>
                      {shortDate(p.previousDate)} · {formatPointValue(p.previousValue, format)}
                    </span>
                  </span>
                  {isNonFinal(p) ? (
                    <span className={styles.tipRow}>
                      <b>{POINT_STATUS_LABEL[p.info!.status]}</b>
                      <span>{p.info!.reason}</span>
                    </span>
                  ) : null}
                </span>
              ) : null}
            </button>
          );
        })}
        {points.map((p, i) =>
          ticks.wide[i] ? (
            <small
              key={`t${p.date}`}
              className={`${styles.tick} ${ticks.narrow[i] ? "" : styles.minor}`}
              style={{ left: `${(100 * i) / (n - 1)}%` }}
              aria-hidden="true"
            >
              {shortDate(p.date)}
            </small>
          ) : null,
        )}
      </div>
      <VisuallyHidden>
        {currentLabel} garis hijau, {previousLabel} garis putus-putus abu-abu.
        {status.some((x) => x !== "final") ? " Bagian garis hijau yang putus-putus adalah data sementara atau parsial; rinciannya ada di catatan di bawah grafik dan kolom Status pada tabel." : ""} Gunakan tombol Lihat tabel untuk data lengkap.
      </VisuallyHidden>
    </div>
  );
}

function PairBars({
  point,
  format,
  currentLabel,
  previousLabel,
}: {
  point: TrendPoint;
  format: ChartFormat;
  currentLabel: string;
  previousLabel: string;
}) {
  const items = [
    { v: point.previousValue, date: point.previousDate, label: previousLabel, color: "#adc1bf", info: undefined },
    { v: point.value, date: point.date, label: currentLabel, color: "#07836b", info: point.info },
  ];
  const top = Math.max(1, ...items.map((i) => (isNum(i.v) ? Math.abs(i.v) : 0)));
  return (
    <div className={styles.pair} role="group" aria-label="Perbandingan dua hari">
      {items.map((it) => (
        <div key={it.label}>
          <b>{formatPointValue(it.v, format)}</b>
          <span
            className={`${styles.bar} ${isNonFinal({ info: it.info }) ? styles.barNonFinal : ""}`}
            style={{ height: isNum(it.v) ? Math.max(4, (145 * Math.abs(it.v)) / top) : 4, background: it.color, opacity: isNum(it.v) ? 1 : 0.4 }}
            aria-hidden="true"
          />
          <span className={styles.pairDate}>
            {longDate(it.date)}
            <small>{it.label}</small>
            {isNonFinal({ info: it.info }) ? (
              <small className={styles.pairStatus}>
                {POINT_STATUS_LABEL[it.info!.status]}: {it.info!.reason}
              </small>
            ) : null}
          </span>
        </div>
      ))}
    </div>
  );
}

function TrendTable({
  points,
  format,
  metricLabel,
  currentLabel,
  previousLabel,
}: {
  points: readonly TrendPoint[];
  format: ChartFormat;
  metricLabel: string;
  currentLabel: string;
  previousLabel: string;
}) {
  const withStatus = points.some(isNonFinal);
  return (
    <div className={styles.tableWrap} tabIndex={0} role="region" aria-label={`Tabel tren ${metricLabel}`}>
      <table className={styles.table}>
        <caption className={styles.caption}>Tren {metricLabel} per hari</caption>
        <thead>
          <tr>
            <th scope="col">Tanggal</th>
            <th scope="col" className={styles.num}>
              {currentLabel}
            </th>
            <th scope="col">Tanggal pembanding</th>
            <th scope="col" className={styles.num}>
              {previousLabel}
            </th>
            {withStatus ? <th scope="col">Status</th> : null}
          </tr>
        </thead>
        <tbody>
          {points.map((p) => (
            <tr key={p.date}>
              <th scope="row">{longDate(p.date)}</th>
              <td className={styles.num}>{formatPointValue(p.value, format)}</td>
              <td>{longDate(p.previousDate)}</td>
              <td className={styles.num}>{formatPointValue(p.previousValue, format)}</td>
              {withStatus ? <td>{isNonFinal(p) ? `${POINT_STATUS_LABEL[p.info!.status]}: ${p.info!.reason}` : "Final"}</td> : null}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
