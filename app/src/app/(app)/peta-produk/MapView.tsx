"use client";

import { Archive, Check, FlaskConical, Pencil, Plus, Trash2 } from "lucide-react";
import { useState, type FormEvent } from "react";
import { PageHeader } from "@/components/PageHeader";
import { Button, Dialog, EmptyState, Notice, Panel, Skeleton, StatusBadge, Tabs } from "@/components/ui";
import { fmtDateTime, num, rp } from "@/domain/format";
import type { Numbers } from "@/domain/product-map/metrics";
import { OFFER_KIND_LABEL, THEME_STATUS_LABEL, type OfferKind } from "@/domain/product-map/types";
import { useApi } from "@/features/api";
import crm from "@/features/crm/crm.module.css";
import { mutate, MutationError } from "@/features/crm/mutate";
import { conversionLabel, durationLabel, MapDiagram, numbersList, rungLabel } from "@/features/product-map/MapDiagram";
import styles from "@/features/product-map/map.module.css";
import { LoadError } from "@/features/ui";
import { RealSendBadge } from "@/features/woowa/RealSendBadge";
import type { MapIssueDto, MapListDto, RungDto, ThemeDto, VersionDto } from "@/types/product-map";
import type { LiveStatusDto } from "@/types/woowa";

interface EditRung {
  key: string;
  source: string;
  target: string;
  kind: OfferKind;
  delay_hours: number;
  valid_hours: number;
  priority: number;
  template_key: string | null;
  active: boolean;
}

interface Edit {
  themeId: string;
  revision: number;
  name: string;
  description: string;
  rungs: EditRung[];
  dirty: boolean;
}

interface SimResult {
  issues: MapIssueDto[];
  steps: { target_name: string; kind: OfferKind; priority: number; offered_at: string; expires_at: string; message: boolean }[];
}

const ZERO: Numbers = { owners: 0, offered: 0, interested: 0, won: 0, revenue: 0, conversion: null, queued: 0 };

const toEdit = (v: VersionDto | null): EditRung[] =>
  (v?.rungs ?? []).map((r) => ({ key: r.key, source: r.source, target: r.target, kind: r.kind, delay_hours: r.delay_hours ?? 0, valid_hours: r.valid_hours ?? 72, priority: r.priority ?? 1, template_key: r.template_key, active: r.active }));

const errorText = (e: unknown): string => (e instanceof Error ? e.message : "Terjadi kesalahan. Coba lagi.");

export function MapView() {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const q = new URLSearchParams();
  if (from) q.set("from", from);
  if (to) q.set("to", to);
  const { data, error, loading, reload } = useApi<MapListDto>(`/api/v1/product-maps${q.size ? `?${q}` : ""}`, { revalidateOn: ["product_map", "pipeline", "payment"] });
  // Muat ulang karena filter tanggal tidak boleh membuang draf yang sedang diedit.
  const [last, setLast] = useState<MapListDto | null>(null);
  if (data && data !== last) setLast(data);
  const list = data ?? last;

  const live = useApi<LiveStatusDto>("/api/v1/woowa/live").data;

  const [themeId, setThemeId] = useState("");
  const [shown, setShown] = useState<"active" | "draft" | "">("");
  const [edit, setEdit] = useState<Edit | null>(null);
  const [rungKey, setRungKey] = useState<string | null>(null);
  const [dialog, setDialog] = useState<"new" | "activate" | "archive" | "simulate" | null>(null);
  const [notice, setNotice] = useState<{ tone: "info" | "amber" | "red"; text: string } | null>(null);
  const [issues, setIssues] = useState<MapIssueDto[]>([]);
  const [busy, setBusy] = useState(false);

  const header = (
    <PageHeader
      title="Peta Produk"
      sub="Produk mana ditawarkan setelah produk mana, dan hasilnya."
      actions={list?.can.edit ? <Button variant="primary" icon={<Plus size={16} aria-hidden="true" />} onClick={() => setDialog("new")}>Tema baru</Button> : undefined}
    />
  );

  if (error) return <>{header}<LoadError error={error} onRetry={reload} what="Peta Produk" /></>;
  if (!list) return <>{header}<Panel pad aria-label="Memuat Peta Produk" aria-busy={loading}><p>Memuat Peta Produk…</p><Skeleton width="50%" height={20} /></Panel></>;

  const theme: ThemeDto | undefined = list.themes.find((t) => t.id === themeId) ?? list.themes[0];
  const editing = edit && theme && edit.themeId === theme.id ? edit : null;
  const side = shown === "draft" && theme?.draft ? "draft" : shown === "active" && theme?.active ? "active" : theme?.active ? "active" : "draft";
  const version = side === "draft" ? (theme?.draft ?? null) : (theme?.active ?? null);
  const name = new Map(list.products.map((p) => [p.id, p.name]));
  const known = new Map([...(theme?.active?.rungs ?? []), ...(theme?.draft?.rungs ?? [])].map((r) => [r.key, r]));
  const rungs: RungDto[] = editing
    ? editing.rungs.map((r) => ({ ...r, source_name: name.get(r.source) ?? "?", target_name: name.get(r.target) ?? "?", numbers: known.get(r.key)?.numbers ?? ZERO }))
    : (version?.rungs ?? []);
  const bad = new Set(issues.map((i) => i.rungKey).filter((k): k is string => !!k));
  const selected = rungs.find((r) => r.key === rungKey) ?? null;

  function choose(id: string) {
    if (editing?.dirty && !window.confirm("Perubahan draf belum disimpan. Pindah tema dan buang perubahan?")) return;
    setThemeId(id);
    setEdit(null);
    setShown("");
    setIssues([]);
    setNotice(null);
  }

  function startEdit() {
    if (!theme) return;
    setEdit({ themeId: theme.id, revision: theme.draft?.revision ?? 0, name: theme.name, description: theme.description, rungs: toEdit(theme.draft ?? theme.active), dirty: false });
    setIssues([]);
    setNotice(null);
  }

  const patchEdit = (patch: Partial<Edit>) => setEdit((e) => (e ? { ...e, ...patch, dirty: true } : e));

  function addRung() {
    const key = crypto.randomUUID();
    const a = list!.products[0]?.id ?? "";
    const b = list!.products[1]?.id ?? "";
    patchEdit({ rungs: [...editing!.rungs, { key, source: a, target: b, kind: "upsell", delay_hours: 72, valid_hours: 72, priority: 1, template_key: list!.templates.find((t) => t.purpose === "upsell")?.key ?? null, active: true }] });
    setRungKey(key);
  }

  async function save() {
    if (!editing || busy) return;
    setBusy(true);
    setNotice(null);
    try {
      const r = await mutate<{ version: number; revision: number; issues: MapIssueDto[] }>(`/api/v1/product-maps/${editing.themeId}/draft`, "PUT", {
        name: editing.name, description: editing.description, revision: editing.revision, rungs: editing.rungs,
      });
      setIssues(r.issues);
      setEdit(null);
      setShown("draft");
      setNotice(r.issues.length ? { tone: "amber", text: `Draf v${r.version} tersimpan. Belum bisa diaktifkan.` } : { tone: "info", text: `Draf v${r.version} tersimpan.` });
      reload();
    } catch (e) {
      setNotice({ tone: "red", text: errorText(e) });
    } finally {
      setBusy(false);
    }
  }

  const detail = list.can.detail;

  return (
    <>
      {header}
      <div style={{ marginBottom: 14 }}>
        <Notice>Satu tawaran aktif per pelanggan. Izin, STOP dan batas frekuensi selalu berlaku.{list.demo ? " Mode simulasi: tidak ada pesan yang dikirim." : ""}</Notice>
      </div>
      <div className={styles.page}>
      {list.themes.length === 0 || !theme ? (
        <Panel pad aria-label="Belum ada tema">
          <EmptyState
            message={list.can.edit ? "Belum ada tema. Buat tema, lalu susun urutan produknya." : "Belum ada peta produk yang aktif."}
            action={list.can.edit ? <Button variant="primary" onClick={() => setDialog("new")}>Tema baru</Button> : undefined}
          />
        </Panel>
      ) : (
        <>
          <div><Tabs label="Tema" value={theme.id} onChange={choose} items={list.themes.map((t) => ({ value: t.id, label: t.name }))} /></div>
          <Panel pad aria-label={theme.name}>
            <div className={styles.bar}>
              <div style={{ minWidth: 0 }}>
                <h2>{editing ? editing.name : theme.name}</h2>
                <div className={crm.row}>
                  <StatusBadge tone={theme.status === "active" ? "green" : "gray"}>{THEME_STATUS_LABEL[theme.status]}</StatusBadge>
                  <RealSendBadge flow={`theme:${theme.id}`} live={live} />
                  <small>
                    {editing ? "Mengedit draf" : version ? (side === "draft" ? `Draf v${version.version}` : `Versi aktif v${version.version}`) : "Belum ada versi"}
                    {!editing && version?.published_at ? ` · aktif sejak ${fmtDateTime(version.published_at)}` : ""}
                  </small>
                </div>
              </div>
              <div className={styles.actions}>
                {editing ? (
                  <>
                    <Button icon={<Plus size={15} aria-hidden="true" />} onClick={addRung} disabled={list.products.length < 2}>Anak tangga</Button>
                    <Button onClick={() => { if (!editing.dirty || window.confirm("Buang perubahan yang belum disimpan?")) { setEdit(null); setIssues([]); } }}>Batal</Button>
                    <Button variant="primary" onClick={save} disabled={busy}>{busy ? "Menyimpan…" : "Simpan draf"}</Button>
                  </>
                ) : (
                  <>
                    {detail && rungs.length ? <Button icon={<FlaskConical size={15} aria-hidden="true" />} onClick={() => setDialog("simulate")}>Simulasikan</Button> : null}
                    {list.can.edit ? <Button icon={<Pencil size={15} aria-hidden="true" />} onClick={startEdit}>Ubah draf</Button> : null}
                    {list.can.activate ? <Button icon={<Archive size={15} aria-hidden="true" />} onClick={() => setDialog("archive")}>Arsipkan</Button> : null}
                    {list.can.activate && theme.draft ? <Button variant="primary" icon={<Check size={15} aria-hidden="true" />} onClick={() => setDialog("activate")}>Aktifkan draf</Button> : null}
                  </>
                )}
              </div>
            </div>
            {!editing && theme.active && theme.draft ? (
              <Tabs label="Versi" value={side} onChange={(v) => setShown(v as "active" | "draft")} items={[{ value: "active", label: `Aktif v${theme.active.version}` }, { value: "draft", label: `Draf v${theme.draft.version}` }]} />
            ) : null}
            {notice ? <div style={{ marginBottom: 12 }}><Notice tone={notice.tone} live>{notice.text}</Notice></div> : null}
            {issues.length ? (
              <div style={{ marginBottom: 12 }}>
                <Notice tone="red" live>
                  Yang perlu diperbaiki:
                  <ul className={styles.issues}>{issues.map((i, n) => <li key={n}>{i.message}</li>)}</ul>
                </Notice>
              </div>
            ) : null}
            {rungs.length ? (
              <MapDiagram rungs={rungs} bad={bad} onSelect={setRungKey} label={`Diagram tangga produk ${theme.name}`} />
            ) : (
              <EmptyState
                message="Belum ada anak tangga. Tambahkan produk asal dan produk tawaran."
                action={editing ? <Button variant="primary" onClick={addRung}>Tambah anak tangga</Button> : list.can.edit ? <Button variant="primary" onClick={startEdit}>Ubah draf</Button> : undefined}
              />
            )}
          </Panel>

          <Panel pad aria-label="Angka per anak tangga">
            <h2 style={{ marginBottom: 10 }}>Angka per anak tangga</h2>
            <div className={styles.range}>
              <label>Ditawari dari<input type="date" value={from || list.range.from} max={to || list.range.to} onChange={(e) => setFrom(e.target.value)} /></label>
              <label>sampai<input type="date" value={to || list.range.to} min={from || list.range.from} onChange={(e) => setTo(e.target.value)} /></label>
            </div>
            {rungs.length ? (
              <div className={styles.scroll} role="region" aria-label="Tabel angka" tabIndex={0}>
                <table className={styles.table}>
                  <thead>
                    <tr><th scope="col">Anak tangga</th><th scope="col">Antre</th><th scope="col">Ditawari</th><th scope="col">Berminat</th><th scope="col">Menang</th><th scope="col">Konversi</th><th scope="col">Pendapatan</th></tr>
                  </thead>
                  <tbody>
                    {rungs.map((r) => (
                      <tr key={r.key}>
                        <th scope="row">{r.source_name} ke {r.target_name} ({OFFER_KIND_LABEL[r.kind]})</th>
                        <td data-label="Antre">{num(r.numbers.queued)}</td>
                        <td data-label="Ditawari">{num(r.numbers.offered)}</td>
                        <td data-label="Berminat">{num(r.numbers.interested)}</td>
                        <td data-label="Menang">{num(r.numbers.won)}</td>
                        <td data-label="Konversi">{conversionLabel(r.numbers)}</td>
                        <td data-label="Pendapatan">{rp(r.numbers.revenue)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p>Belum ada angka untuk tema ini.</p>
            )}
          </Panel>
        </>
      )}
      </div>

      <Dialog open={!!selected} onClose={() => setRungKey(null)} title={selected ? `${selected.source_name} ke ${selected.target_name}` : "Anak tangga"} fullOnMobile>
        {selected && editing ? (
          <RungForm
            key={selected.key}
            rung={editing.rungs.find((r) => r.key === selected.key)!}
            list={list}
            onDone={(next) => {
              patchEdit({ rungs: editing.rungs.map((r) => (r.key === next.key ? next : r)) });
              setRungKey(null);
            }}
            onRemove={() => {
              patchEdit({ rungs: editing.rungs.filter((r) => r.key !== selected.key) });
              setRungKey(null);
            }}
          />
        ) : selected ? (
          <>
            <p>{rungLabel(selected)}</p>
            <dl style={{ display: "grid", gridTemplateColumns: "1fr auto", gap: "8px 16px", margin: "14px 0 0" }}>
              {selected.valid_hours === null ? null : (<><dt>Berlaku</dt><dd style={{ margin: 0 }}>{durationLabel(selected.valid_hours)}</dd></>)}
              {numbersList(selected.numbers).map(([k, v]) => (
                <div key={k} style={{ display: "contents" }}><dt>{k}</dt><dd style={{ margin: 0 }}>{v}</dd></div>
              ))}
            </dl>
          </>
        ) : null}
      </Dialog>

      <NewThemeDialog open={dialog === "new"} onClose={() => setDialog(null)} onDone={(id) => { setThemeId(id); setEdit(null); setIssues([]); setNotice({ tone: "info", text: "Tema dibuat. Pilih Ubah draf untuk menyusun tangga." }); reload(); }} />

      {theme ? (
        <>
          <ReasonDialog
            open={dialog === "activate"}
            title={`Aktifkan draf ${theme.name}`}
            text="Tawaran yang sudah berjalan tetap memakai versi lama. Tawaran baru memakai versi ini."
            action="Aktifkan"
            onClose={() => setDialog(null)}
            onSubmit={async (reason) => {
              try {
                const r = await mutate<{ version: number }>(`/api/v1/product-maps/${theme.id}/activate`, "POST", { revision: theme.draft!.revision, reason });
                setIssues([]);
                setShown("active");
                setNotice({ tone: "info", text: `Versi ${r.version} aktif.` });
                reload();
              } catch (e) {
                const found = e instanceof MutationError ? (e.info.issues as unknown as MapIssueDto[] | undefined) : undefined;
                if (!found) throw e;
                setIssues(found);
                setShown("draft");
                setNotice({ tone: "red", text: errorText(e) });
              }
            }}
          />
          <ReasonDialog
            open={dialog === "archive"}
            title={`Arsipkan ${theme.name}`}
            text="Antrean tawaran dari tema ini dibatalkan. Tawaran yang sudah terkirim tetap berjalan."
            action="Arsipkan"
            onClose={() => setDialog(null)}
            onSubmit={async (reason) => {
              await mutate(`/api/v1/product-maps/${theme.id}/archive`, "POST", { reason });
              setThemeId("");
              setNotice({ tone: "info", text: "Tema diarsipkan." });
              reload();
            }}
          />
          <SimulateDialog open={dialog === "simulate"} onClose={() => setDialog(null)} rungs={rungs} />
        </>
      ) : null}
    </>
  );
}

function RungForm({ rung, list, onDone, onRemove }: { rung: EditRung; list: MapListDto; onDone: (r: EditRung) => void; onRemove: () => void }) {
  const [r, setR] = useState(rung);
  const set = (patch: Partial<EditRung>) => setR((x) => ({ ...x, ...patch }));
  const product = (label: string, value: string, onChange: (v: string) => void) => (
    <label>
      {label}
      <select required value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Pilih produk</option>
        {list.products.map((p) => <option key={p.id} value={p.id}>{p.name}{p.active ? "" : " (nonaktif)"}</option>)}
      </select>
    </label>
  );
  const number = (label: string, value: number, min: number, max: number, onChange: (v: number) => void) => (
    <label>
      {label}
      <input type="number" required inputMode="numeric" step={1} min={min} max={max} value={Number.isNaN(value) ? "" : value} onChange={(e) => onChange(e.target.valueAsNumber)} />
    </label>
  );
  return (
    <form className={styles.fields} onSubmit={(e) => { e.preventDefault(); onDone(r); }}>
      {product("Produk asal", r.source, (v) => set({ source: v }))}
      {product("Ditawari", r.target, (v) => set({ target: v }))}
      <label>
        Jenis
        <select value={r.kind} onChange={(e) => set({ kind: e.target.value as OfferKind, template_key: r.template_key === null ? null : (list.templates.find((t) => t.purpose === e.target.value)?.key ?? null) })}>
          <option value="upsell">Upsell</option>
          <option value="cross_sell">Cross-sell</option>
        </select>
      </label>
      {number("Prioritas (1 tertinggi)", r.priority, 1, 1000, (v) => set({ priority: v }))}
      {number("Jeda setelah kandidat (jam)", r.delay_hours, 0, 8760, (v) => set({ delay_hours: v }))}
      {number("Masa berlaku (jam)", r.valid_hours, 1, 8760, (v) => set({ valid_hours: v }))}
      <label className={styles.wide}>
        Pesan tawaran
        <select value={r.template_key ?? ""} onChange={(e) => set({ template_key: e.target.value || null })}>
          <option value="">Tanpa pesan otomatis, buat tugas CS</option>
          {list.templates.filter((t) => t.purpose === r.kind).map((t) => <option key={t.key} value={t.key}>{t.title}</option>)}
        </select>
      </label>
      {r.template_key ? <p className={`${styles.wide} ${crm.mini}`}>{list.templates.find((t) => t.key === r.template_key)?.body}</p> : null}
      <label className={`${styles.check} ${styles.wide}`}>
        <input type="checkbox" checked={r.active} onChange={(e) => set({ active: e.target.checked })} />
        Aktif
      </label>
      <div className={`${styles.actions} ${styles.wide}`} style={{ justifyContent: "space-between" }}>
        <Button tone="danger" icon={<Trash2 size={15} aria-hidden="true" />} onClick={onRemove}>Hapus</Button>
        <Button variant="primary" type="submit">Pakai</Button>
      </div>
    </form>
  );
}

function NewThemeDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: (id: string) => void }) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setErr("");
    try {
      const r = await mutate<{ id: string }>("/api/v1/product-maps", "POST", { name, description });
      setName("");
      setDescription("");
      onClose();
      onDone(r.id);
    } catch (x) {
      setErr(errorText(x));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open={open} onClose={onClose} title="Tema baru" fullOnMobile>
      <form onSubmit={submit}>
        <label className={crm.field}>Nama tema<input required minLength={3} maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder="Mis. Pernikahan" /></label>
        <label className={crm.field}>Keterangan<textarea maxLength={500} value={description} onChange={(e) => setDescription(e.target.value)} /></label>
        {err ? <div style={{ marginTop: 12 }}><Notice tone="red" live>{err}</Notice></div> : null}
        <div className={crm.actions}>
          <Button onClick={onClose}>Batal</Button>
          <Button variant="primary" type="submit" disabled={busy}>{busy ? "Membuat…" : "Buat tema"}</Button>
        </div>
      </form>
    </Dialog>
  );
}

function ReasonDialog({ open, title, text, action, onClose, onSubmit }: { open: boolean; title: string; text: string; action: string; onClose: () => void; onSubmit: (reason: string) => Promise<void> }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setErr("");
    try {
      await onSubmit(reason);
      setReason("");
      onClose();
    } catch (x) {
      setErr(errorText(x));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open={open} onClose={onClose} title={title}>
      <form onSubmit={submit}>
        <p>{text}</p>
        <label className={crm.field}>Alasan<input required minLength={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
        {err ? <div style={{ marginTop: 12 }}><Notice tone="red" live>{err}</Notice></div> : null}
        <div className={crm.actions}>
          <Button onClick={onClose}>Batal</Button>
          <Button variant="primary" type="submit" disabled={busy}>{busy ? "Memproses…" : action}</Button>
        </div>
      </form>
    </Dialog>
  );
}

function SimulateDialog({ open, onClose, rungs }: { open: boolean; onClose: () => void; rungs: RungDto[] }) {
  const sources = [...new Map(rungs.map((r) => [r.source, r.source_name]))];
  const [source, setSource] = useState("");
  const [result, setResult] = useState<SimResult | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const chosen = sources.some(([id]) => id === source) ? source : (sources[0]?.[0] ?? "");
  async function run(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setErr("");
    try {
      setResult(
        await mutate<SimResult>("/api/v1/product-maps/simulate", "POST", {
          source: chosen,
          rungs: rungs.map((r) => ({ key: r.key, source: r.source, target: r.target, kind: r.kind, delay_hours: r.delay_hours, valid_hours: r.valid_hours, priority: r.priority, template_key: r.template_key, active: r.active })),
        }),
      );
    } catch (x) {
      setErr(errorText(x));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open={open} onClose={() => { setResult(null); onClose(); }} title="Simulasikan urutan tawaran" fullOnMobile>
      <form onSubmit={run}>
        <p>Pelanggan contoh yang menjadi kandidat hari ini dan tidak membeli apa pun. Tidak ada data yang berubah.</p>
        <label className={crm.field}>
          Sudah memiliki
          <select value={chosen} onChange={(e) => { setSource(e.target.value); setResult(null); }}>
            {sources.map(([id, n]) => <option key={id} value={id}>{n}</option>)}
          </select>
        </label>
        <div className={crm.actions}><Button variant="primary" type="submit" disabled={busy || !chosen}>{busy ? "Menghitung…" : "Jalankan"}</Button></div>
      </form>
      {err ? <Notice tone="red" live>{err}</Notice> : null}
      {result ? (
        <div aria-live="polite">
          {result.issues.length ? <Notice tone="amber">Draf ini masih punya masalah: {result.issues.map((i) => i.message).join(" ")}</Notice> : null}
          {result.steps.length ? (
            <ol>
              {result.steps.map((s, i) => (
                <li key={i} style={{ marginTop: 10 }}>
                  <b>{s.target_name}</b> ({OFFER_KIND_LABEL[s.kind]}, prioritas {s.priority})
                  <br />
                  <small>Ditawari {fmtDateTime(s.offered_at)}, berlaku sampai {fmtDateTime(s.expires_at)}. {s.message ? "Pesan WA otomatis." : "Tugas CS."}</small>
                </li>
              ))}
            </ol>
          ) : (
            <p>Tidak ada tawaran untuk produk ini.</p>
          )}
        </div>
      ) : null}
    </Dialog>
  );
}
