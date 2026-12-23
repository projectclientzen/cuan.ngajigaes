import { Pencil, Target } from "lucide-react";
import Link from "next/link";
import { useId } from "react";
import { pct as fmtPct, rp } from "@/domain/format";
import { VisuallyHidden } from "../VisuallyHidden/VisuallyHidden";
import { goalPct, trackWidth } from "./goal";
import styles from "./GoalCard.module.css";

export interface GoalCardProps {
  /** Nama bulan, mis. "Desember". */
  monthLabel: string;
  /** null = target belum ditetapkan. */
  goal: number | null;
  actual: number | null;
  /** Nama dasar bila bukan omzet, mis. "gross profit". */
  basisLabel?: string;
  /** true bila angka masih sementara (sumber belanja tertunda). */
  provisional?: boolean;
  /** Bila tidak diberikan dihitung dari actual / goal. */
  pct?: number | null;
  /** Kebutuhan per hari (dibulatkan ke atas). null = belum bisa dihitung. */
  dailyNeed: number | null;
  /** true bila pengguna berizin mengubah target. */
  canEdit?: boolean;
  /** Dipakai dari komponen klien. */
  onEdit?: () => void;
  /** Dipakai dari komponen server (tautan ke form ubah target). */
  editHref?: string;
  /** Ikon pensil hanya hiasan (halaman sudah punya tombol "Ubah target" lain): disembunyikan dari pembaca layar dan urutan Tab. */
  decorativeEdit?: boolean;
  className?: string;
}

/** Kartu target bulanan hijau berilustrasi masjid. Tinggi awal 337 px (306 px di ponsel). */
export function GoalCard({ monthLabel, goal, actual, basisLabel, provisional = false, pct, dailyNeed, canEdit = false, onEdit, editHref, decorativeEdit = false, className }: GoalCardProps) {
  const headingId = useId();
  const cls = [styles.goal, className ?? ""].filter(Boolean).join(" ");
  const hasGoal = goal != null && goal > 0;
  const value = pct ?? goalPct(actual, goal);
  const done = hasGoal && value != null && value >= 100;
  const editable = canEdit && (onEdit || editHref);
  // Target ada tetapi aktual belum diketahui (mis. belanja iklan belum tersinkron): jangan tampil 0%.
  const unknown = hasGoal && actual == null;

  return (
    <section className={cls} aria-labelledby={headingId}>
      <div className={styles.head}>
        <h2 id={headingId}>Target {monthLabel}</h2>
        {hasGoal && editable ? (
          editHref && !onEdit ? (
            <Link href={editHref} className={styles.edit} aria-label="Ubah target">
              <Pencil size={14} aria-hidden="true" />
            </Link>
          ) : (
            <button
              type="button"
              className={styles.edit}
              aria-label={decorativeEdit ? undefined : "Ubah target"}
              aria-hidden={decorativeEdit ? true : undefined}
              tabIndex={decorativeEdit ? -1 : undefined}
              onClick={onEdit}
            >
              <Pencil size={14} aria-hidden="true" />
            </button>
          )
        ) : null}
      </div>
      {unknown ? (
        <div className={styles.empty}>
          <div className={styles.emptyTitle}>{basisLabel ? basisLabel[0]!.toUpperCase() + basisLabel.slice(1) : "Realisasi"} belum tersedia</div>
          <p>Target {rp(goal as number)}. Menunggu data belanja iklan, atau peran Anda tidak boleh melihatnya.</p>
        </div>
      ) : hasGoal && value != null ? (
        <>
          <div className={styles.big}>
            <VisuallyHidden>{fmtPct(value)}</VisuallyHidden>
            <span aria-hidden="true">
              {fmtPct(value).slice(0, -1)}
              <em>%</em>
            </span>
          </div>
          <p className={styles.line}>
            {actual != null ? rp(actual) : "—"}{" "}
            <span>
              dari {rp(goal as number)}
              {basisLabel ? ` · ${basisLabel}` : ""}
              {provisional ? " · sementara" : ""}
            </span>
          </p>
          <div
            className={styles.track}
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(trackWidth(value))}
            aria-label={`Realisasi target ${monthLabel}`}
          >
            <i style={{ width: `${trackWidth(value)}%` }} />
          </div>
          <div className={styles.daily}>
            <Target size={16} aria-hidden="true" />
            {done ? (
              <b>Target tercapai</b>
            ) : dailyNeed != null ? (
              <>
                Perlu <b>{rp(dailyNeed)}</b> / hari
              </>
            ) : (
              <>Kebutuhan harian belum tersedia</>
            )}
          </div>
        </>
      ) : (
        <div className={styles.empty}>
          <div className={styles.emptyTitle}>Target belum ditetapkan</div>
          <p>Tetapkan target omzet bulanan untuk melihat laju dan kebutuhan harian.</p>
          {canEdit && (onEdit || editHref) ? (
            editHref && !onEdit ? (
              <Link href={editHref} className={styles.set}>
                Atur target
              </Link>
            ) : (
              <button type="button" className={styles.set} onClick={onEdit}>
                Atur target
              </button>
            )
          ) : null}
        </div>
      )}
      <div className={styles.mosque} aria-hidden="true" />
    </section>
  );
}
