"use client";

import { useId, useState, type FormEvent } from "react";
import { Button, Dialog, Notice, Panel, StatusBadge, useToast } from "@/components/ui";
import { fmtDateTime } from "@/domain/format";
import { MutationError, mutate } from "@/features/crm/mutate";
import type { UnresolvedDto } from "@/types/woowa";
import styles from "./woowa.module.css";

type Item = UnresolvedDto["items"][number];
const SOURCE: Record<Item["source"], string> = { broadcast: "Broadcast", flow: "Alur", postpurchase: "Pascabeli", peta: "Peta Produk" };

/** Pesan yang hasilnya belum pasti. Pemilik memutuskan; sistem tidak pernah mengirim ulang. */
export function UnresolvedPanel({ data, canResolve, onDone }: { data: UnresolvedDto | null | undefined; canResolve: boolean; onDone: () => void }) {
  const [target, setTarget] = useState<Item | null>(null);
  if (!data || data.total === 0) return null;
  return (
    <div style={{ marginBottom: "var(--gap)" }}>
      <Panel title="Pesan belum pasti" pad>
        <Notice tone="amber">Kami tidak tahu apakah pesan ini sampai ke WhatsApp. Periksa di WhatsApp pengirim, lalu putuskan. Pesan tidak dikirim ulang.</Notice>
        {data.total > data.items.length ? <p className={styles.muted}>{`Menampilkan ${data.items.length} dari ${data.total} pesan.`}</p> : null}
        <ul className={styles.list} aria-label="Pesan belum pasti">
          {data.items.map((m) => (
            <li key={m.id} className={styles.item}>
              <div className={styles.main}>
                <b>{m.name ?? "Kontak"} · {m.phone}</b>
                <small className={styles.muted}>{SOURCE[m.source]} · {m.template}{m.sent_at ? ` · dicoba ${fmtDateTime(m.sent_at)}` : ""}</small>
              </div>
              <div className={styles.badges}>
                <StatusBadge tone={m.left ? "gray" : "amber"}>{m.left ? "Ditandai tidak pasti" : m.status === "sending" ? "Sedang dikirim" : "Belum diketahui"}</StatusBadge>
                {canResolve && m.can_resolve ? <Button size="small" onClick={() => setTarget(m)}>Putuskan</Button> : null}
              </div>
            </li>
          ))}
        </ul>
        {canResolve ? null : <small className={styles.muted}>Hanya pemilik yang dapat memutuskan.</small>}
      </Panel>
      <Dialog open={!!target} onClose={() => setTarget(null)} title="Putuskan status pesan">
        {target ? <ResolveForm key={target.id} item={target} onClose={() => setTarget(null)} onDone={onDone} /> : null}
      </Dialog>
    </div>
  );
}

function ResolveForm({ item, onClose, onDone }: { item: Item; onClose: () => void; onDone: () => void }) {
  const id = useId();
  const toast = useToast();
  const [outcome, setOutcome] = useState<"sent" | "not_sent" | "">("");
  const [evidence, setEvidence] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!outcome) return setErr("Pilih terkirim atau tidak terkirim.");
    if (outcome === "sent" && evidence.trim().length < 3) return setErr("Isi bukti pesan terkirim.");
    if (reason.trim().length < 3) return setErr("Isi alasan.");
    setBusy(true);
    setErr(null);
    try {
      await mutate(`/api/v1/woowa/messages/${item.id}/resolve`, "POST", { outcome, evidence: outcome === "sent" ? evidence.trim() : "", reason: reason.trim() });
      toast.show("Status pesan dicatat");
      onDone();
      onClose();
    } catch (e2) {
      setErr(e2 instanceof MutationError ? e2.message : "Gagal menyimpan. Muat ulang daftar lalu periksa.");
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit} noValidate>
      <p>{item.name ?? "Kontak"} · {item.phone} · {item.template}</p>
      <div className={styles.checks} role="radiogroup" aria-label="Hasil pesan">
        <label><input type="radio" name={`${id}-o`} checked={outcome === "sent"} onChange={() => setOutcome("sent")} /> Terkirim (sertakan bukti)</label>
        <label><input type="radio" name={`${id}-o`} checked={outcome === "not_sent"} onChange={() => setOutcome("not_sent")} /> Tidak terkirim</label>
      </div>
      {outcome === "sent" ? (
        <label className={styles.field} htmlFor={`${id}-e`}>
          Bukti
          <input id={`${id}-e`} value={evidence} onChange={(e) => setEvidence(e.target.value)} maxLength={300} />
          <span className={styles.hint}>Contoh: terlihat centang dua di WhatsApp pengirim pukul 10.05.</span>
        </label>
      ) : null}
      <label className={styles.field} htmlFor={`${id}-r`}>
        Alasan
        <textarea id={`${id}-r`} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
      </label>
      {err ? <span className={styles.err} role="alert">{err}</span> : null}
      <div className={styles.actions}>
        <Button onClick={onClose} disabled={busy}>Batal</Button>
        <Button type="submit" variant="primary" disabled={busy}>{busy ? "Menyimpan…" : "Simpan putusan"}</Button>
      </div>
    </form>
  );
}
