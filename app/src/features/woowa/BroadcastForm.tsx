"use client";

import { useId, useMemo, useState, type FormEvent } from "react";
import { Button, Notice } from "@/components/ui";
import type { BroadcastDto, BroadcastMode, BroadcastOptions } from "@/types/woowa";
import { fromWibInput, toWibInput } from "./labels";
import styles from "./woowa.module.css";

export interface FormValues {
  name: string;
  mode: BroadcastMode;
  template_key: string;
  template_version: number;
  segment: { bought_product_ids: string[]; target_product_id: string | null; paid_within_days: number | null };
  link_url: string | null;
  link_expires_at: string | null;
  expires_at: string | null;
  internal_numbers: string[];
}

/** Formulir segmen dan pesan. Dipakai untuk draf baru dan untuk mengubah draf. */
export function BroadcastForm({
  options, initial, busy, submitLabel, onSubmit, disabledReason,
}: {
  options: BroadcastOptions;
  initial?: BroadcastDto;
  busy: boolean;
  submitLabel: string;
  onSubmit: (v: FormValues) => void;
  /** Bila diisi, formulir hanya-baca dan alasan ditampilkan. */
  disabledReason?: string | null;
}) {
  const uid = useId();
  const first = options.templates[0];
  const [name, setName] = useState(initial?.name ?? "");
  const [mode, setMode] = useState<BroadcastMode>(initial?.mode ?? "simulation");
  const [tpl, setTpl] = useState(initial ? `${initial.template.key}@${initial.template.version}` : first ? `${first.key}@${first.version}` : "");
  const [bought, setBought] = useState(initial?.segment.bought_product_ids[0] ?? "");
  const [target, setTarget] = useState(initial?.segment.target_product_id ?? "");
  const [days, setDays] = useState(initial?.segment.paid_within_days ? String(initial.segment.paid_within_days) : "");
  const [link, setLink] = useState(initial?.link_url ?? "");
  const [linkExp, setLinkExp] = useState(toWibInput(initial?.link_expires_at ?? null));
  const [exp, setExp] = useState(toWibInput(initial?.expires_at ?? null));
  const [numbers, setNumbers] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const readOnly = !!disabledReason;
  const t = useMemo(() => options.templates.find((x) => `${x.key}@${x.version}` === tpl), [options.templates, tpl]);

  function submit(e: FormEvent) {
    e.preventDefault();
    const err: Record<string, string> = {};
    if (name.trim().length < 3) err.name = "Nama minimal 3 karakter.";
    if (t?.needs_link && !/^https:\/\//i.test(link.trim())) err.link = "Template ini membutuhkan tautan penawaran yang diawali https://";
    if (days.trim() && !(Number.isInteger(Number(days)) && Number(days) >= 1)) err.days = "Isi bilangan bulat hari, minimal 1.";
    const nums = numbers.split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean);
    if (mode === "internal_test" && nums.length === 0 && !(initial && initial.internal_numbers > 0)) err.numbers = "Uji internal membutuhkan daftar nomor yang disetujui.";
    setErrors(err);
    if (Object.keys(err).length) return;
    const [key, ver] = tpl.split("@");
    onSubmit({
      name: name.trim(), mode, template_key: key!, template_version: Number(ver),
      segment: { bought_product_ids: bought ? [bought] : [], target_product_id: target || null, paid_within_days: days.trim() ? Number(days) : null },
      link_url: link.trim() || null, link_expires_at: fromWibInput(linkExp), expires_at: fromWibInput(exp), internal_numbers: nums,
    });
  }

  return (
    <form onSubmit={submit} noValidate aria-label="Segmen dan pesan">
      {readOnly ? <div style={{ marginBottom: 12 }}><Notice>{disabledReason}</Notice></div> : null}
      <fieldset disabled={readOnly || busy} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
        <div className={styles.fields}>
          <label className={`${styles.field} ${styles.wide}`} htmlFor={`${uid}-name`}>
            Nama broadcast
            <input id={`${uid}-name`} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} aria-invalid={!!errors.name} aria-describedby={errors.name ? `${uid}-name-e` : undefined} />
            {errors.name ? <span id={`${uid}-name-e`} className={styles.err}>{errors.name}</span> : null}
          </label>
          <label className={styles.field} htmlFor={`${uid}-mode`}>
            Mode
            <select id={`${uid}-mode`} value={mode} onChange={(e) => setMode(e.target.value as BroadcastMode)}>
              {options.modes.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
            </select>
            <span className={styles.hint}>
              {mode === "simulation" ? "Pesan hanya direkam, tidak dikirim ke penyedia." : mode === "internal_test" ? "Hanya ke nomor yang Anda setujui. Tidak aktif di lingkungan ini." : "Mengirim ke pelanggan. Dimatikan di lingkungan ini."}
            </span>
          </label>
          <label className={styles.field} htmlFor={`${uid}-bought`}>
            Pembeli produk
            <select id={`${uid}-bought`} value={bought} onChange={(e) => setBought(e.target.value)}>
              <option value="">Semua pembeli yang sudah lunas</option>
              {options.products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          <label className={styles.field} htmlFor={`${uid}-target`}>
            Produk yang ditawarkan
            <select id={`${uid}-target`} value={target} onChange={(e) => setTarget(e.target.value)}>
              <option value="">Tanpa produk tujuan</option>
              {options.products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            <span className={styles.hint}>Yang sudah memilikinya dikecualikan dari audiens.</span>
          </label>
          <label className={styles.field} htmlFor={`${uid}-days`}>
            Lunas dalam (hari terakhir)
            <input id={`${uid}-days`} inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value)} placeholder="Kosong = tanpa batas" aria-invalid={!!errors.days} />
            {errors.days ? <span className={styles.err}>{errors.days}</span> : null}
          </label>
          <label className={`${styles.field} ${styles.wide}`} htmlFor={`${uid}-tpl`}>
            Template pesan
            <select id={`${uid}-tpl`} value={tpl} onChange={(e) => setTpl(e.target.value)}>
              {options.templates.map((x) => <option key={`${x.key}@${x.version}`} value={`${x.key}@${x.version}`}>{x.title} (v{x.version})</option>)}
            </select>
          </label>
          {t ? <p className={`${styles.wide} ${styles.mini} ${styles.muted}`} style={{ gridColumn: "1/-1", margin: "8px 0 0" }}>{t.body}</p> : null}
          <label className={styles.field} htmlFor={`${uid}-link`}>
            Tautan penawaran {t?.needs_link ? "(wajib)" : ""}
            <input id={`${uid}-link`} type="url" inputMode="url" value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://" aria-invalid={!!errors.link} />
            {errors.link ? <span className={styles.err}>{errors.link}</span> : null}
          </label>
          <label className={styles.field} htmlFor={`${uid}-linkexp`}>
            Tautan berlaku sampai (WIB)
            <input id={`${uid}-linkexp`} type="datetime-local" value={linkExp} onChange={(e) => setLinkExp(e.target.value)} />
          </label>
          <label className={styles.field} htmlFor={`${uid}-exp`}>
            Batas waktu kirim (WIB)
            <input id={`${uid}-exp`} type="datetime-local" value={exp} onChange={(e) => setExp(e.target.value)} />
            <span className={styles.hint}>Pesan yang belum terkirim setelah ini dibatalkan. Tidak bergeser bila jadwal bergeser.</span>
          </label>
          {mode === "internal_test" ? (
            <label className={`${styles.field} ${styles.wide}`} htmlFor={`${uid}-nums`}>
              Nomor uji internal yang disetujui {initial && initial.internal_numbers > 0 ? `(${initial.internal_numbers} tersimpan, isi untuk mengganti)` : ""}
              <textarea id={`${uid}-nums`} value={numbers} onChange={(e) => setNumbers(e.target.value)} placeholder="Satu nomor per baris" aria-invalid={!!errors.numbers} />
              {errors.numbers ? <span className={styles.err}>{errors.numbers}</span> : null}
            </label>
          ) : null}
        </div>
        {!readOnly ? (
          <div className={styles.actions}>
            <Button type="submit" variant="primary" disabled={busy}>{busy ? "Menyimpan…" : submitLabel}</Button>
          </div>
        ) : null}
      </fieldset>
    </form>
  );
}
