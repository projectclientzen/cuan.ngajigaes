// Status titik data untuk grafik (F16, PRD frontend 14): final, sementara (hari berjalan belum tutup) dan parsial
// (sumber tertunda atau sinkron belum lengkap). Murni. Nol sah dan null tetap dibedakan oleh grafik/kartu sendiri;
// ini hanya membedakan data yang masih bisa berubah dari data yang sudah final.

export type PointStatus = "final" | "provisional" | "partial";

export const POINT_STATUS_LABEL: Record<PointStatus, string> = { final: "Final", provisional: "Sementara", partial: "Parsial" };

export interface PointInfo {
  status: PointStatus;
  /** Alasan satu kalimat untuk teks (tooltip, tabel, catatan, pembaca layar). Kosong untuk final. */
  reason: string;
}

export interface StatusInput {
  /** Tanggal WIB hari berjalan (dari as_of). null = tidak diketahui: tidak ada penanda hari berjalan. */
  today: string | null;
  /** true bila metrik bergantung pada data Meta (belanja iklan, laba setelah iklan). */
  usesMeta: boolean;
  /** Status sumber Meta pada respons; hanya "stale" dan "error" dianggap tertunda. */
  metaState?: string | null;
  /** Sinkron Meta terakhir yang berhasil (ISO). null saat tertunda = seluruh hari tidak terjamin. */
  metaLastSuccessAt?: string | null;
  /** Hari yang diketahui kosong pada sinkron harian (sync.daily.missing_days). */
  missingDays?: readonly string[];
  /** Sinkron hari berjalan baru sebagian (sync.daily.today_partial). */
  todayPartial?: boolean;
}

/** Tanggal WIB dari ISO apa pun. */
export function wibDay(iso: string): string {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? iso.slice(0, 10) : new Date(t + 7 * 3_600_000).toISOString().slice(0, 10);
}

const FINAL: PointInfo = { status: "final", reason: "" };

export function classifyDay(date: string, i: StatusInput): PointInfo {
  if (i.usesMeta) {
    const delayed = i.metaState === "stale" || i.metaState === "error";
    if (delayed && (!i.metaLastSuccessAt || date >= wibDay(i.metaLastSuccessAt))) {
      return { status: "partial", reason: "Sinkron Meta tertunda, biaya iklan hari ini belum lengkap" };
    }
    if (i.missingDays?.includes(date)) return { status: "partial", reason: "Laporan harian Meta untuk hari ini belum masuk" };
    if (i.today === date && i.todayPartial) return { status: "partial", reason: "Sinkron Meta hari berjalan baru sebagian" };
  }
  if (i.today === date) return { status: "provisional", reason: "Hari berjalan belum tutup, angka masih bisa berubah" };
  return FINAL;
}

export function classifyDays(dates: readonly string[], i: StatusInput): Map<string, PointInfo> {
  return new Map(dates.map((d) => [d, classifyDay(d, i)] as const));
}

/** Ringkasan teks untuk catatan di bawah grafik. Kosong bila semua final. */
export function statusNotes(points: readonly { date: string; info?: PointInfo }[]): string[] {
  const out: string[] = [];
  for (const status of ["partial", "provisional"] as const) {
    const hit = points.filter((p) => p.info?.status === status);
    if (hit.length === 0) continue;
    const reasons = [...new Set(hit.map((p) => p.info!.reason))];
    out.push(`${POINT_STATUS_LABEL[status]}: ${compactDates(hit.map((p) => p.date))} (${reasons.join("; ").toLowerCase()})`);
  }
  return out;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
const dm = (d: string) => `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]}`;

/** "14–15 Des", "3 Des, 15 Des". Hari berurutan digabung. */
export function compactDates(dates: readonly string[]): string {
  const sorted = [...dates].sort();
  const groups: string[][] = [];
  for (const d of sorted) {
    const g = groups[groups.length - 1];
    if (g && Date.parse(d) - Date.parse(g[g.length - 1]!) === 86_400_000) g.push(d);
    else groups.push([d]);
  }
  return groups.map((g) => (g.length === 1 ? dm(g[0]!) : g[0]!.slice(5, 7) === g[g.length - 1]!.slice(5, 7) ? `${Number(g[0]!.slice(8, 10))}–${dm(g[g.length - 1]!)}` : `${dm(g[0]!)}–${dm(g[g.length - 1]!)}`)).join(", ");
}
