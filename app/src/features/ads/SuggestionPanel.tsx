"use client";

import type { ReactNode } from "react";
import { Notice, Panel, SuggestionBadge } from "@/components/ui";
import { fmtTime, mult, num, pct, rp } from "@/domain/format";
import type { AdSuggestion, SuggestionPeriod } from "@/types/saran";
import styles from "./suggestion.module.css";

/** Baris fakta: nilai tidak dipecah ke baris kedua (angka rupiah tetap utuh di ponsel). */
function Row({ label, sub, value }: { label: string; sub?: string; value: ReactNode }) {
  return (
    <div className={styles.fact}>
      <div>
        <span>{label}</span>
        {sub ? <small>{sub}</small> : null}
      </div>
      <b>{value}</b>
    </div>
  );
}

const rpOrDash = (v: string | null) => (v === null ? "—" : rp(Number(v)));

function PeriodCol({ title, p }: { title: string; p: SuggestionPeriod | null }) {
  return (
    <div className={styles.col} role="group" aria-label={title}>
      <h3>{title}</h3>
      {p ? (
        <>
          <small>{`${p.from} s.d. ${p.to}`}</small>
          <dl>
            <dt>Belanja</dt>
            <dd>{rp(Number(p.spend))}</dd>
            <dt>Impresi</dt>
            <dd>{num(p.impressions)}</dd>
            <dt>Order lunas</dt>
            <dd>{num(p.paid_orders)}</dd>
            <dt>CPA paid</dt>
            <dd>{rpOrDash(p.cpa)}</dd>
            <dt>CTR tautan</dt>
            <dd>{p.ctr === null ? "—" : pct(p.ctr, 2)}</dd>
            <dt>Frekuensi</dt>
            <dd>{p.frequency === null ? "—" : mult(p.frequency)}</dd>
          </dl>
        </>
      ) : (
        <small>Belum ada data pada rentang ini.</small>
      )}
    </div>
  );
}

/** Panel "Saran mesin" (PRD 17, FE07). Angka dan ambang berasal dari server; layar tidak menghitung aturan kedua. */
export function SuggestionPanel({ s }: { s: AdSuggestion }) {
  const tone = s.action === "increase" ? "info" : s.action === "maintain" ? "info" : s.action === "fatigue" || s.action === "data_hold" ? "amber" : "red";
  const decided = s.reasons.filter((r) => r.code.startsWith("KEPUTUSAN_"));
  return (
    <Panel pad title="Saran mesin" aria-label="Saran mesin" action={<SuggestionBadge action={s.action} />}>
      <p className={styles.title}>{s.title}</p>
      <Notice tone={tone}>{s.summary}</Notice>
      {s.alerts
        .filter((a) => a.action !== s.action)
        .map((a) => (
          <Notice key={a.code} tone="red" live>
            {a.text}
          </Notice>
        ))}
      {s.proposal ? (
        <p className={styles.proposal}>
          <b>{s.proposal.kind === "increase" ? `Usulan: naikkan ${s.proposal.step_pct}%` : `Usulan: turunkan ${s.proposal.step_pct}%`}.</b> {s.proposal.note}
        </p>
      ) : null}
      {s.checks.length > 0 ? (
        <ul className={styles.list} aria-label="Periksa dulu">
          {s.checks.map((c) => (
            <li key={c}>{c}</li>
          ))}
        </ul>
      ) : null}
      {decided.length > 0 ? (
        <>
          <h3 className={styles.sub}>Batas yang dipakai</h3>
          <ul className={styles.list}>
            {decided.map((r) => (
              <li key={r.code}>{r.text}</li>
            ))}
          </ul>
        </>
      ) : null}
      {s.needed_evidence.length > 0 ? (
        <>
          <h3 className={styles.sub}>Bukti yang masih diperlukan</h3>
          <ul className={styles.list}>
            {s.needed_evidence.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
        </>
      ) : null}
      <h3 className={styles.sub}>Pembanding dua periode matang</h3>
      <p className={styles.note}>{s.comparator}</p>
      <div className={styles.cols}>
        <PeriodCol title="Periode ini" p={s.current} />
        <PeriodCol title="Periode sebelumnya" p={s.previous} />
      </div>
      {s.limits ? (
        <>
          <Row label="Batas CPA (sebelum biaya tetap)" value={rp(Number(s.limits.cpa_limit))} sub="Penjualan bersih − HPP − biaya variabel per order" />
          <Row label="Target CPA" value={rpOrDash(s.limits.cpa_target)} sub={`Menyisakan kontribusi ${rp(Number(s.limits.contribution_per_order))} per order`} />
          <Row label="ROAS impas / target" value={`${s.limits.roas_break_even === null ? "—" : mult(s.limits.roas_break_even)} / ${s.limits.roas_target === null ? "—" : mult(s.limits.roas_target)}`} />
        </>
      ) : null}
      {s.budget ? (
        <Row label="Sisa pagu iklan bulan ini" value={s.budget.remaining === null ? "Pagu belum diatur" : rp(Number(s.budget.remaining))} sub={`Belanja ${rp(Number(s.budget.spent))}${s.budget.limit ? ` dari pagu ${rp(Number(s.budget.limit))}` : ""}`} />
      ) : null}
      <Row label="Versi aturan" value={s.rule_version} sub="Ambang adalah parameter uji yang perlu dikalibrasi" />
      <Row label="PIC" value={s.pic?.name ?? "Belum ditetapkan"} />
      <Row label="Tinjau berikutnya" value={s.review_at} sub={`Dievaluasi ${fmtTime(s.evaluated_at)} WIB`} />
      <small className={styles.foot}>Hanya usulan. Aplikasi tidak mengubah budget atau iklan di Meta; perubahan dilakukan manual di Ads Manager.</small>
    </Panel>
  );
}
