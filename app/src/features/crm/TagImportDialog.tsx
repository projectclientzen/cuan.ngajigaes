"use client";

import "@/features/zod-tanpa-jit";
import { useState, type ChangeEvent, type FormEvent } from "react";
import { Button, Dialog, Notice } from "@/components/ui";
import { num } from "@/domain/format";
import { TAG_CSV_MAX_BYTES, type TagImportSummary } from "@/domain/tag-import";
import styles from "./crm.module.css";
import { mutate } from "./mutate";

type Result = TagImportSummary & { applied: boolean };

/** Impor tag dari CSV (mis. daftar hadir webinar): pratinjau dulu, baru diterapkan. */
export function TagImportDialog({ open, onClose, onApplied }: { open: boolean; onClose: () => void; onApplied: () => void }) {
  const [csv, setCsv] = useState("");
  const [preview, setPreview] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const change = (text: string) => {
    setCsv(text);
    setPreview(null);
    setErr("");
  };
  async function pick(e: ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    if (!f) return;
    if (f.size > TAG_CSV_MAX_BYTES) return setErr("Berkas terlalu besar (maksimal 200 KB).");
    change(await f.text());
  }
  async function send(e: FormEvent, apply: boolean) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setErr("");
    try {
      const r = await mutate<Result>("/api/v1/contacts/tags/import", "POST", { csv, apply });
      setPreview(r);
      if (r.applied) onApplied();
    } catch (x) {
      setErr((x as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onClose={() => { change(""); onClose(); }} title="Impor tag dari CSV" fullOnMobile>
      <form onSubmit={(e) => void send(e, false)}>
        <p>Dua kolom: contact_id dan tag. Contoh tag kehadiran: webinar-hadir:pranikah atau webinar-absen:pranikah.</p>
        <label className={styles.field}>
          Berkas CSV
          <input type="file" accept=".csv,text/csv" onChange={(e) => void pick(e)} />
        </label>
        <label className={styles.field}>
          Atau tempel isinya
          <textarea required value={csv} onChange={(e) => change(e.target.value)} placeholder={"contact_id,tag\n...,webinar-hadir:pranikah"} />
        </label>
        {err ? <div style={{ marginTop: 12 }}><Notice tone="red" live>{err}</Notice></div> : null}
        {preview ? (
          <div style={{ marginTop: 12 }}>
            <Notice tone={preview.unmatched_count ? "amber" : "info"} live>
              {preview.applied ? "Diterapkan" : "Pratinjau"}: {num(preview.total)} baris, {num(preview.to_add)} tag {preview.applied ? "ditambahkan" : "akan ditambahkan"}, {num(preview.already)} sudah ada, {num(preview.unmatched_count)} tidak cocok.
            </Notice>
            {preview.unmatched.length ? (
              <ul className={styles.list} aria-label="Baris tidak cocok">
                {preview.unmatched.slice(0, 10).map((u) => (
                  <li key={u.row}><small>Baris {u.row}: {u.reason}</small></li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
        <div className={styles.actions}>
          <Button type="submit" disabled={busy || !csv.trim()}>Periksa</Button>
          <Button variant="primary" disabled={busy || !preview || preview.applied || preview.to_add === 0} onClick={(e) => void send(e, true)}>Terapkan</Button>
        </div>
      </form>
    </Dialog>
  );
}
