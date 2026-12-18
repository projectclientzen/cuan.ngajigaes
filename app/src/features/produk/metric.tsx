import type { ReactNode } from "react";
import { rp } from "@/domain/format";
import type { Metric } from "@/types/api";

const WHY: Record<string, string> = {
  FORBIDDEN_FIELD: "Dibatasi peran",
  NO_ORDERS: "Belum ada order lunas",
  NOT_STARTED: "Belum dimulai",
  NO_AD_LINKED: "Belum dikaitkan ke iklan",
  NO_DATA_IN_WINDOW: "Belum ada data pada jendela tes",
  META_STALE: "Sementara: Meta tertunda",
  META_PARTIAL: "Sementara: sinkron Meta parsial",
  META_ACCESS_ERROR: "Sementara: akses Meta gagal",
  META_UNAVAILABLE: "Sementara: data Meta belum tersedia",
  COST_MISSING: "HPP belum diisi",
  FEE_MISSING: "Biaya transaksi belum tercatat",
};

export const whyText = (reason?: string): string => (reason ? (WHY[reason] ?? reason) : "Belum tersedia");

/** Nol sah tampil sebagai Rp0; null tampil "—" dengan alasan; sementara diberi catatan. Keempatnya terlihat berbeda (F16). */
export function metricText(m: Metric<string>, fmt: (n: number) => string = rp): { text: string; note: string | null } {
  if (m.value === null) return { text: "—", note: whyText(m.reason ?? (m.state === "unavailable" ? undefined : m.state)) };
  const note = m.state === "stale" || m.state === "incomplete" || m.state === "partial" ? whyText(m.reason ?? "META_STALE") : null;
  return { text: fmt(Number(m.value)), note };
}

/** Nilai metrik dengan catatan kecil bila hilang atau sementara. */
export function MetricValue({ m, fmt }: { m: Metric<string>; fmt?: (n: number) => string }): ReactNode {
  const { text, note } = metricText(m, fmt);
  return (
    <span title={note ?? undefined}>
      {text}
      {note ? <small style={{ display: "block", fontWeight: 500 }}>{note}</small> : null}
    </span>
  );
}
