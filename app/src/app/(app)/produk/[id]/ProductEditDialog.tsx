"use client";

import { Plus, Trash2 } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Button, Dialog, Notice, useToast } from "@/components/ui";
import { CHECKLIST_MANUAL } from "@/domain/produk";
import type { ProductDetailResponse, ProductPatchRequest, SalesStatus } from "@/types/produk";
import { ApiRequestError, apiFetch } from "@/features/api";
import shared from "@/features/shared.module.css";
import styles from "./detail.module.css";

const SALES_LABEL: Record<SalesStatus, string> = { inactive: "Belum dijual", active: "Aktif", paused: "Ditunda", retired: "Arsip" };

interface Line {
  component_id: string;
  quantity: number;
}

export function ProductEditDialog({ open, onClose, data, onSaved }: { open: boolean; onClose: () => void; data: ProductDetailResponse; onSaved: () => void }) {
  return (
    <Dialog open={open} onClose={onClose} title={`Ubah ${data.product.name}`} size="lg" fullOnMobile>
      {/* Dipasang hanya saat terbuka: isian awal diambil sekali, pembaruan langsung tidak menimpa yang sedang diketik. */}
      {open ? <Form data={data} onClose={onClose} onSaved={onSaved} /> : null}
    </Dialog>
  );
}

function Form({ data, onClose, onSaved }: { data: ProductDetailResponse; onClose: () => void; onSaved: () => void }) {
  const p = data.product;
  const toast = useToast();
  const [revision, setRevision] = useState(p.revision);
  const [sales, setSales] = useState<SalesStatus>(p.sales_status);
  const [readiness, setReadiness] = useState(p.readiness);
  const [checklist, setChecklist] = useState<Record<string, boolean>>(Object.fromEntries(data.checklist.filter((c) => c.source === "manual").map((c) => [c.key, c.done])));
  const [owner, setOwner] = useState<string>(p.owner?.id ?? "");
  const [lines, setLines] = useState<Line[]>(data.bundle.lines.map((l) => ({ component_id: l.component_id, quantity: l.quantity })));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);

  // Daftar pilihan dibekukan saat dialog dibuka agar pembaruan langsung dari penyunting lain tidak mengubah isi pilihan.
  const [salesOptions] = useState<SalesStatus[]>(() => [p.sales_status, ...data.allowed_sales_status.filter((s) => s !== p.sales_status)]);
  const candidates = data.bundle_candidates ?? [];

  async function submit(e: FormEvent) {
    e.preventDefault();
    const body: ProductPatchRequest = { revision };
    if (sales !== p.sales_status) body.sales_status = sales;
    if (readiness !== p.readiness) body.readiness = readiness;
    const changed = Object.fromEntries(Object.entries(checklist).filter(([k, v]) => data.checklist.find((c) => c.key === k)?.done !== v));
    if (Object.keys(changed).length) body.checklist = changed;
    if (owner !== (p.owner?.id ?? "")) body.owner_id = owner || null;
    if (JSON.stringify(lines) !== JSON.stringify(data.bundle.lines.map((l) => ({ component_id: l.component_id, quantity: l.quantity })))) body.bundle = lines;
    if (Object.keys(body).length === 1) {
      onClose();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await apiFetch<ProductDetailResponse>(`/api/v1/products/${p.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      toast.show("Produk diperbarui.");
      onSaved();
      onClose();
    } catch (err) {
      if (err instanceof ApiRequestError && err.kind === "conflict") setConflict(true);
      else setError(err instanceof Error ? err.message : "Gagal menyimpan. Coba lagi.");
    } finally {
      setBusy(false);
    }
  }

  async function refresh() {
    try {
      const r = await apiFetch<ProductDetailResponse>(`/api/v1/products/${p.id}`);
      setRevision(r.product.revision);
      setConflict(false);
      // Tidak memuat ulang halaman: dialog tetap terbuka dengan isian pengguna; data halaman menyusul lewat pembaruan langsung.
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal memuat ulang.");
    }
  }

  return (
    <form onSubmit={submit} noValidate>
      {conflict ? (
        <Notice tone="amber" live>
          Produk sudah diubah oleh pengguna lain. Isian Anda dipertahankan.{" "}
          <Button variant="link" size="small" onClick={refresh}>
            Muat ulang revisi
          </Button>
        </Notice>
      ) : null}
      {error ? (
        <Notice tone="red" live>
          {error}
        </Notice>
      ) : null}
      <label className={shared.field}>
        <span className={shared.lbl}>Status jual</span>
        <select value={sales} onChange={(e) => setSales(e.target.value as SalesStatus)}>
          {salesOptions.map((s) => (
            <option key={s} value={s} disabled={(s === "active" && !!data.held.active && readiness !== "ready") || (s === "retired" && !!data.held.retired)}>
              {SALES_LABEL[s]}
            </option>
          ))}
        </select>
        {data.held.retired ? <small className={styles.why}>Arsip ditahan: {data.held.retired}</small> : null}
        {sales === "active" && readiness !== "ready" ? <small className={styles.why}>{data.held.active}</small> : null}
      </label>

      <fieldset className={`${shared.fieldset} ${shared.field}`}>
        <legend>Kesiapan</legend>
        <div className={shared.radios} style={{ gridTemplateColumns: "repeat(2,minmax(0,1fr))" }}>
          {(["draft", "ready"] as const).map((r) => (
            <label key={r} className={shared.radio}>
              <input type="radio" name="readiness" checked={readiness === r} onChange={() => setReadiness(r)} />
              {r === "draft" ? "Draf" : "Siap"}
            </label>
          ))}
        </div>
        {data.held.ready && readiness === "draft" ? <small className={styles.why}>{data.held.ready}</small> : null}
      </fieldset>

      <fieldset className={`${shared.fieldset} ${shared.field}`}>
        <legend>Butir cek kesiapan</legend>
        <div className={styles.checks}>
          {CHECKLIST_MANUAL.map((c) => (
            <label key={c.key}>
              <input type="checkbox" checked={checklist[c.key] === true} onChange={(e) => setChecklist({ ...checklist, [c.key]: e.target.checked })} />
              {c.label}
            </label>
          ))}
        </div>
      </fieldset>

      <label className={shared.field}>
        <span className={shared.lbl}>PIC</span>
        <select value={owner} onChange={(e) => setOwner(e.target.value)}>
          <option value="">Belum ditetapkan</option>
          {(data.assignable_owners ?? []).map((u) => (
            <option key={u.id} value={u.id}>
              {u.name}
            </option>
          ))}
        </select>
      </label>

      <fieldset className={`${shared.fieldset} ${shared.field}`}>
        <legend>Komposisi bundel</legend>
        <div className={styles.lines}>
          {lines.map((l, i) => (
            <div key={i} className={styles.line}>
              <select aria-label={`Komponen ${i + 1}`} value={l.component_id} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, component_id: e.target.value } : x)))}>
                {candidates.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              <input aria-label={`Jumlah komponen ${i + 1}`} type="number" min={1} max={99} value={l.quantity} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, quantity: Number(e.target.value) } : x)))} />
              <Button size="small" aria-label={`Hapus komponen ${i + 1}`} icon={<Trash2 size={15} aria-hidden="true" />} onClick={() => setLines(lines.filter((_, j) => j !== i))} />
            </div>
          ))}
          {lines.length < 10 && candidates.some((c) => !lines.some((l) => l.component_id === c.id)) ? (
            <Button
              size="small"
              icon={<Plus size={15} aria-hidden="true" />}
              onClick={() => setLines([...lines, { component_id: candidates.find((c) => !lines.some((l) => l.component_id === c.id))!.id, quantity: 1 }])}
            >
              Tambah komponen
            </Button>
          ) : null}
        </div>
        <small className={shared.hint}>Server menolak komposisi yang membentuk siklus antar bundel.</small>
      </fieldset>

      <Button variant="primary" type="submit" wide disabled={busy}>
        {busy ? "Menyimpan…" : "Simpan perubahan"}
      </Button>
    </form>
  );
}
