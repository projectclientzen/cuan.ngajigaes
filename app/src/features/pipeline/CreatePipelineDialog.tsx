"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Button, Dialog, Notice } from "@/components/ui";
import { useApi } from "@/features/api";
import styles from "@/features/crm/crm.module.css";
import { mutate } from "@/features/crm/mutate";
import type { CrmOptions, PipelineList } from "@/types/crm";

export function CreatePipelineDialog({ open, onClose, list }: { open: boolean; onClose: () => void; list: PipelineList | null }) {
  const router = useRouter();
  const opts = useApi<CrmOptions>(open ? "/api/v1/crm/options" : null);
  const [name, setName] = useState("");
  const [source, setSource] = useState("blank");
  const [src, setSrc] = useState("");
  const [tgt, setTgt] = useState("");
  const [assignee, setAssignee] = useState("deal_owner");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const tpl = list?.templates.find((t) => t.id === source);
  const copy = source.startsWith("copy:");

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      const body: Record<string, unknown> = { name };
      if (copy) body.copy_from = source.slice(5);
      else if (source !== "blank") {
        body.template = source;
        body.params = { assignee_id: assignee, ...(src ? { source_product_id: src } : {}), ...(tgt && !tpl?.source_only ? { target_product_id: tgt } : {}) };
      } else body.template = "blank";
      const r = await mutate<{ id: string }>("/api/v1/pipelines", "POST", body);
      onClose();
      router.push(`/pipeline/${r.id}/editor`);
    } catch (x) {
      setErr((x as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onClose={onClose} title="Buat alur" fullOnMobile>
      <form onSubmit={submit}>
        <p>Salinan selalu menjadi draf tanpa penerima aktif. Anda meninjau dan mengaktifkannya sendiri.</p>
        <label className={styles.field}>
          Nama alur
          <input required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} placeholder="Mis. Pengingat bayar Fiqih Thaharah" />
        </label>
        <label className={styles.field}>
          Mulai dari
          <select value={source} onChange={(e) => setSource(e.target.value)}>
            <option value="blank">Kanvas kosong</option>
            {list?.templates.map((t) => (
              <option key={t.id} value={t.id}>
                Templat: {t.name}
              </option>
            ))}
            {list?.pipelines.map((p) => (
              <option key={p.id} value={`copy:${p.id}`}>
                Salin: {p.name}
              </option>
            ))}
          </select>
        </label>
        {tpl ? <p className={styles.mini} style={{ marginTop: 8 }}>{tpl.summary}</p> : null}
        {tpl?.needs_products ? (
          <>
            <label className={styles.field}>
              Produk asal
              <select required value={src} onChange={(e) => setSrc(e.target.value)}>
                <option value="">Pilih produk</option>
                {opts.data?.products.map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </select>
            </label>
            {tpl.source_only ? null : (
              <label className={styles.field}>
                Produk tujuan
                <select required value={tgt} onChange={(e) => setTgt(e.target.value)}>
                  <option value="">Pilih produk</option>
                  {opts.data?.products.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
              </label>
            )}
          </>
        ) : null}
        {tpl ? (
          <label className={styles.field}>
            PIC tugas CS
            <select value={assignee} onChange={(e) => setAssignee(e.target.value)}>
              <option value="deal_owner">PIC peluang</option>
              {opts.data?.users.map((u) => (
                <option key={u.id} value={u.id}>{u.name}</option>
              ))}
            </select>
          </label>
        ) : null}
        {err ? (
          <div style={{ marginTop: 12 }}>
            <Notice tone="red" live>{err}</Notice>
          </div>
        ) : null}
        <div className={styles.actions}>
          <Button onClick={onClose}>Batal</Button>
          <Button type="submit" variant="primary" disabled={busy || !name.trim()}>
            {busy ? "Membuat…" : "Buat draf"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
