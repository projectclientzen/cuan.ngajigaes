import { useId } from "react";
import { isNum, smoothPath, valuesToPoints } from "./curve";
import styles from "./Sparkline.module.css";

export interface SparklineProps {
  values: readonly (number | null | undefined)[];
  color: string;
  className?: string;
}

/** Grafik mini area + garis. Dekoratif (aria-hidden); nilai ada di teks kartu. */
export function Sparkline({ values, color, className }: SparklineProps) {
  const gid = "spark" + useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const nums = values.filter(isNum);
  if (nums.length < 2) return null;
  const d = smoothPath(valuesToPoints(nums, 96, 28));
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
      <path d={d} fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
