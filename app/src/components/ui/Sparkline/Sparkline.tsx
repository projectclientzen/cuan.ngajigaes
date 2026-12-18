import { useId } from "react";
import type { PointStatus } from "@/domain/data-status";
import { styledSegments } from "../TrendChart/chartMath";
import { isNum, smoothPath, valuesToPoints, type Pt } from "./curve";
import styles from "./Sparkline.module.css";

export interface SparklineProps {
  values: readonly (number | null | undefined)[];
  /** F16: status tiap nilai (sejajar dengan values). Ruas menuju titik sementara/parsial digambar putus-putus. */
  status?: readonly PointStatus[];
  color: string;
  className?: string;
}

/** Grafik mini area + garis. Dekoratif (aria-hidden); nilai ada di teks kartu. */
export function Sparkline({ values, status, color, className }: SparklineProps) {
  const gid = "spark" + useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const kept = values.map((v, i) => [v, status?.[i] ?? ("final" as PointStatus)] as const).filter((x): x is readonly [number, PointStatus] => isNum(x[0]));
  const nums = kept.map((x) => x[0]);
  if (nums.length < 2) return null;
  const pts: Pt[] = valuesToPoints(nums, 96, 28);
  const d = smoothPath(pts);
  const segs = styledSegments({ start: 0, end: nums.length - 1 }, kept.map((x) => x[1]));
  const nonFinal = segs.some((g) => g.style !== "final");
  return (
    <svg
      className={[styles.spark, className ?? ""].filter(Boolean).join(" ")}
      viewBox="-1 -3 99 36"
      preserveAspectRatio="none"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient id={gid} x2="0" y2="1">
          <stop stopColor={color} stopOpacity=".18" />
          <stop offset="1" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={`${d} V34 H0 Z`} fill={`url(#${gid})`} />
      {nonFinal ? (
        segs.map((g) => (
          <path
            key={`${g.start}-${g.style}`}
            d={smoothPath(pts.slice(g.start, g.end + 1))}
            fill="none"
            stroke={color}
            strokeWidth="2"
            strokeLinecap={g.style === "final" ? "round" : "butt"}
            strokeDasharray={g.style === "provisional" ? "4 3" : g.style === "partial" ? "1.5 3" : undefined}
            vectorEffect="non-scaling-stroke"
          />
        ))
      ) : (
        <path d={d} fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      )}
    </svg>
  );
}
