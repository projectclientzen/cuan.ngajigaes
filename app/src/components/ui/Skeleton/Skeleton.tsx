import type { CSSProperties } from "react";
import { VisuallyHidden } from "../VisuallyHidden/VisuallyHidden";
import styles from "./Skeleton.module.css";

export interface SkeletonProps {
  width?: string | number;
  height?: string | number;
  radius?: string | number;
  className?: string;
}

/** Placeholder bergeometri tetap. Tidak pernah menampilkan angka (jangan berkedip jadi Rp0). */
export function Skeleton({ width = "100%", height = 16, radius = 6, className }: SkeletonProps) {
  const style: CSSProperties = { width, height, borderRadius: radius };
  return <span className={[styles.sk, className ?? ""].filter(Boolean).join(" ")} style={style} aria-hidden="true" />;
}

/** Placeholder kartu KPI (geometri sama dengan MetricCard). */
export function MetricCardSkeleton() {
  return (
    <div className={styles.kpi} role="status" aria-busy="true">
      <VisuallyHidden>Memuat…</VisuallyHidden>
      <div className={styles.kpiLabel}>
        <Skeleton width={30} height={30} radius={9} />
        <Skeleton width="45%" height={14} />
      </div>
      <Skeleton width="70%" height={30} radius={8} />
      <div className={styles.kpiFoot}>
        <Skeleton width={62} height={22} />
        <Skeleton width="38%" height={24} />
      </div>
    </div>
  );
}

/** Placeholder panel dengan tinggi tetap (grafik, target, tabel). */
export function PanelSkeleton({ height = 337, label = "Memuat…" }: { height?: number | string; label?: string }) {
  return (
    <div className={styles.panel} style={{ minHeight: height }} role="status" aria-busy="true">
      <VisuallyHidden>{label}</VisuallyHidden>
      <Skeleton width="38%" height={20} />
      <Skeleton width="100%" height="calc(100% - 40px)" radius={10} className={styles.fill} />
    </div>
  );
}
