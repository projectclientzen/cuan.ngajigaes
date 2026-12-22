"use client";

import "@/features/zod-tanpa-jit";
import { ChevronDown, Copy, Maximize2, Minus, Play, Plus, Redo2, Trash2, Undo2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PageHeader } from "@/components/PageHeader";
import { Button, Dialog, Notice, Panel, StatusBadge, useToast } from "@/components/ui";
import { fmtTime } from "@/domain/format";
import { defaultConfig, DEFAULT_LABEL, portsOf } from "@/domain/pipeline/config";
import { SCENARIO_IDS, SCENARIO_LABEL } from "@/domain/pipeline/simulate";
import { PORT_LABEL, STEP_KINDS, STEP_KIND_LABEL, type Definition, type Port, type StepDef, type StepKind } from "@/domain/pipeline/types";
import { validateDefinition, type Issue } from "@/domain/pipeline/validate";
import { newIdempotencyKey } from "@/features/api";
import styles from "@/features/crm/crm.module.css";
import { mutate, type MutationError } from "@/features/crm/mutate";
import { PIPELINE_STATUS_LABEL, pipelineTone } from "@/features/crm/labels";
import { ConfigForm } from "@/features/pipeline/ConfigForm";
import { diffDefinitions } from "@/features/pipeline/diff";
import { FlowCanvas, canvasSize, stepKindIcon, type Highlight } from "@/features/pipeline/FlowCanvas";
import { PipelineControls } from "@/features/pipeline/PipelineControls";
import { CreatePipelineDialog } from "@/features/pipeline/CreatePipelineDialog";
import type { PipelineDetail, PipelineList, SimResultDto } from "@/types/crm";
import ed from "./editor.module.css";

type SaveState = { state: "saved" | "dirty" | "saving" | "error" | "conflict"; at: string | null; message?: string };

const SERVER_ONLY = new Set(["PRODUCT_MISSING", "ASSIGNEE_NO_ACCESS", "CONFLICT_OTHER_PIPELINE"]);
const MAX_UNDO = 80;
const clone = <T,>(x: T): T => structuredClone(x);

function uniqueKey(def: Definition, kind: StepKind): string {
  const keys = new Set(def.steps.map((s) => s.step_key));
  for (let i = 1; ; i++) {
    const k = `${kind}_${i}`;
    if (!keys.has(k)) return k;
  }
}

export function Editor({ id, initial, list, canEdit, canActivate, reload }: { id: string; initial: PipelineDetail; list: PipelineList | null; canEdit: boolean; canActivate: boolean; reload: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const draft = initial.draft;
  const shown = draft ?? initial.active;
  const readOnly = !canEdit || !draft;

  const [def, setDef] = useState<Definition>(() => clone(shown?.definition ?? { steps: [], edges: [] }));
  const [rev, setRev] = useState(draft?.revision ?? 0);
  const [selected, setSelected] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [undo, setUndo] = useState<Definition[]>([]);
  const [redo, setRedo] = useState<Definition[]>([]);
  const [save, setSave] = useState<SaveState>({ state: "saved", at: draft?.updated_at ?? null });
  const [serverIssues, setServerIssues] = useState<Issue[]>(initial.issues.filter((i) => SERVER_ONLY.has(i.code)));
  const [hl, setHl] = useState<Highlight | undefined>(undefined);
  const [menu, setMenu] = useState(false);
  const [simOpen, setSimOpen] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [delKey, setDelKey] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [insKind, setInsKind] = useState<StepKind>("task");
  const [insPort, setInsPort] = useState<string>("");

  const defRef = useRef(def);
  const revRef = useRef(rev);
  const dirty = useRef(false);
  const saving = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastEdit = useRef<{ key: string; at: number } | null>(null);
  const wbRef = useRef<HTMLDivElement>(null);

  const issues = useMemo(() => [...validateDefinition(def), ...serverIssues], [def, serverIssues]);
  const bad = useMemo(() => new Set(issues.filter((i) => i.level === "error" && i.step_key).map((i) => i.step_key!)), [issues]);
  const errors = issues.filter((i) => i.level === "error");
  const step = def.steps.find((s) => s.step_key === selected) ?? null;
  const hasTrigger = def.steps.some((s) => s.kind === "trigger");

  const flush = useCallback(async (): Promise<boolean> => {
    if (readOnly) return true;
    if (saving.current) return false;
    if (!dirty.current) return true;
    saving.current = true;
    setSave((s) => ({ ...s, state: "saving", message: undefined }));
    const snapshot = defRef.current;
    dirty.current = false;
    try {
      const r = await mutate<{ revision: number; saved_at: string; issues: Issue[] }>(`/api/v1/pipelines/${id}/draft`, "PUT", {
        revision: revRef.current,
        steps: snapshot.steps.map((s) => ({ step_key: s.step_key, kind: s.kind, label: s.label, x: s.x, y: s.y, config: s.config })),
        edges: snapshot.edges.map((e) => ({ from: e.from, to: e.to, port: e.port })),
      });
      revRef.current = r.revision;
      setRev(r.revision);
      setServerIssues(r.issues.filter((i) => SERVER_ONLY.has(i.code)));
      setSave({ state: dirty.current ? "dirty" : "saved", at: r.saved_at });
      return !dirty.current;
    } catch (e) {
      dirty.current = true;
      const err = e as MutationError;
      if (err.status === 409 && err.code === "REVISION_CONFLICT") {
        setSave((s) => ({ ...s, state: "conflict", message: err.message }));
        setConflict(true);
      } else {
        setSave((s) => ({ ...s, state: "error", message: err.message }));
      }
      return false;
    } finally {
      saving.current = false;
    }
  }, [id, readOnly]);

  useEffect(() => {
    defRef.current = def;
  }, [def]);

  // Muat awal: perkecil kanvas agar seluruh alur terlihat bila lebih lebar dari wadah (sekali, setelah tata letak).
  useEffect(() => {
    const el = wbRef.current?.querySelector<HTMLElement>('[role="group"]');
    if (!el) return;
    const { w } = canvasSize(defRef.current);
    const z = Math.max(0.5, Math.min(1, Math.round(((el.clientWidth - 8) / w) * 100) / 100));
    if (z < 1) setZoom(z);
  }, []);

  const schedule = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush().then(() => dirty.current && !saving.current && save.state !== "conflict" && void 0), 700);
  }, [flush, save.state]);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  // Simpan ulang bila ada perubahan baru saat penyimpanan sebelumnya berlangsung.
  useEffect(() => {
    if (save.state === "dirty") schedule();
  }, [save.state, schedule]);

  const edit = useCallback(
    (next: Definition, coalesce?: string) => {
      if (readOnly) return;
      const now = Date.now();
      const same = coalesce && lastEdit.current?.key === coalesce && now - lastEdit.current.at < 900;
      lastEdit.current = coalesce ? { key: coalesce, at: now } : null;
      if (!same) setUndo((u) => [...u.slice(-MAX_UNDO + 1), clone(defRef.current)]);
      setRedo([]);
      defRef.current = next;
      setDef(next);
      setHl(undefined);
      dirty.current = true;
      setSave((s) => (s.state === "saving" ? s : { ...s, state: "dirty" }));
      schedule();
    },
    [readOnly, schedule],
  );

  const doUndo = () => {
    const prev = undo.at(-1);
    if (!prev) return;
    setUndo((u) => u.slice(0, -1));
    setRedo((r) => [...r, clone(defRef.current)]);
    defRef.current = prev;
    setDef(prev);
    dirty.current = true;
    setSave((s) => ({ ...s, state: "dirty" }));
    schedule();
  };
  const doRedo = () => {
    const nxt = redo.at(-1);
    if (!nxt) return;
    setRedo((r) => r.slice(0, -1));
    setUndo((u) => [...u, clone(defRef.current)]);
    defRef.current = nxt;
    setDef(nxt);
    dirty.current = true;
    setSave((s) => ({ ...s, state: "dirty" }));
    schedule();
  };

  // ---- Operasi blok ----
  const patchStep = (key: string, patch: Partial<StepDef>, coalesce?: string) => {
    const steps = def.steps.map((s) => (s.step_key === key ? { ...s, ...patch } : s));
    let edges = def.edges;
    if (patch.config) {
      const ns = steps.find((s) => s.step_key === key)!;
      const valid = new Set<string>(portsOf(ns));
      edges = edges.filter((e) => e.from !== key || valid.has(e.port));
    }
    edit({ steps, edges }, coalesce ?? `p:${key}`);
  };

  const setEdge = (from: string, port: Port, to: string) => {
    const edges = def.edges.filter((e) => !(e.from === from && e.port === port));
    if (to) edges.push({ from, to, port });
    edit({ ...def, edges });
  };

  function addStep(kind: StepKind, opts: { after?: { from: string; port: Port; to?: string } } = {}) {
    if (kind === "trigger" && hasTrigger) return;
    const key = uniqueKey(def, kind);
    const anchor = selected ? def.steps.find((s) => s.step_key === selected) : undefined;
    const maxY = Math.max(0, ...def.steps.map((s) => s.y));
    const x = anchor ? anchor.x : 0;
    const y = anchor ? anchor.y + 150 : maxY + 150;
    const ns: StepDef = { step_key: key, kind, label: DEFAULT_LABEL[kind], x: Math.max(0, x), y, config: defaultConfig(kind) };
    let edges = def.edges.slice();
    // Tambah saat sebuah blok dipilih: sambungkan ke port pertama yang masih kosong (tanpa seret).
    const from = opts.after?.from ?? anchor?.step_key;
    if (from && kind !== "trigger") {
      const fs = def.steps.find((s) => s.step_key === from)!;
      const port = opts.after?.port ?? portsOf(fs).find((p) => !edges.some((e) => e.from === from && e.port === p));
      if (port) {
        const old = edges.find((e) => e.from === from && e.port === port);
        edges = edges.filter((e) => e !== old);
        edges.push({ from, to: key, port });
        // Sisipan: blok lama menjadi tujuan blok baru (bila blok baru punya port next)
        if (old && portsOf(ns).includes("next")) edges.push({ from: key, to: old.to, port: "next" });
      }
    }
    edit({ steps: [...def.steps, ns], edges });
    setSelected(key);
    setMenu(false);
    queueMicrotask(() => document.querySelector<HTMLElement>(`[data-step="${key}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" }));
  }

  function removeStep(key: string) {
    edit({ steps: def.steps.filter((s) => s.step_key !== key), edges: def.edges.filter((e) => e.from !== key && e.to !== key) });
    setSelected(null);
    setDelKey(null);
  }

  function duplicate(key: string) {
    const s = def.steps.find((x) => x.step_key === key);
    if (!s || s.kind === "trigger") return;
    const nk = uniqueKey(def, s.kind);
    edit({ ...def, steps: [...def.steps, { ...clone(s), step_key: nk, label: `${s.label} (salinan)`, x: s.x + 30, y: s.y + 30 }] });
    setSelected(nk);
  }

  function focusStep(key: string | null) {
    if (!key) return;
    setSelected(key);
    setReviewOpen(false);
    setTimeout(() => {
      const el = document.querySelector<HTMLElement>(`[data-step="${key}"]`);
      el?.scrollIntoView({ block: "center", inline: "center" });
      el?.focus();
    }, 50);
  }

  function fit() {
    const el = wbRef.current?.querySelector<HTMLElement>('[role="group"]');
    if (!el) return;
    const { w } = canvasSize(def);
    setZoom(Math.max(0.4, Math.min(1, Math.round(((el.clientWidth - 8) / w) * 100) / 100)));
  }

  async function makeDraft() {
    try {
      await mutate(`/api/v1/pipelines/${id}/new-draft`, "POST", {});
      reload();
    } catch (e) {
      toast.show((e as Error).message);
    }
  }

  async function saveCopy() {
    try {
      const r = await mutate<{ id: string }>("/api/v1/pipelines", "POST", {
        name: `${initial.pipeline.name} (salinan)`,
        definition: { steps: def.steps.map((s) => ({ step_key: s.step_key, kind: s.kind, label: s.label, x: s.x, y: s.y, config: s.config })), edges: def.edges },
      });
      toast.show("Salinan tersimpan sebagai draf baru");
      router.push(`/pipeline/${r.id}/editor`);
    } catch (e) {
      toast.show((e as Error).message);
    }
  }

  const connected = step ? portsOf(step).filter((p) => def.edges.some((e) => e.from === step.step_key && e.port === p)) : [];
  const nodeLabel = (k: string) => def.steps.find((s) => s.step_key === k)?.label ?? k;
  const saveText =
    readOnly ? "Hanya baca"
    : save.state === "saving" ? "Menyimpan…"
    : save.state === "dirty" ? "Perubahan belum tersimpan"
    : save.state === "error" ? "Gagal menyimpan"
    : save.state === "conflict" ? "Konflik revisi"
    : save.at ? `Tersimpan ${fmtTime(save.at)}` : "Tersimpan";

  return (
    <>
      <PageHeader
        title="Pipeline CRM"
        sub="Atur alur dan uji dengan pelanggan simulasi."
        actions={
          <>
            <label className={styles.row} style={{ gap: 8 }}>
              <span className="sr-only" style={{ position: "absolute", left: -9999 }}>Pilih alur</span>
              <select
                className={styles.sel}
                aria-label="Pilih alur"
                value={id}
                onChange={(e) => {
                  if (e.target.value === "__new") setCreateOpen(true);
                  else router.push(`/pipeline/${e.target.value}/editor`);
                }}
              >
                {(list?.pipelines ?? [{ id, name: initial.pipeline.name }]).map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
                {canEdit ? <option value="__new">＋ Buat alur / salin…</option> : null}
              </select>
            </label>
            <Button variant="primary" icon={<Play size={16} aria-hidden="true" />} onClick={() => setSimOpen(true)}>
              Simulasikan
            </Button>
            <Button onClick={() => void flush().then(() => setReviewOpen(true))} disabled={!shown}>
              Tinjau versi
            </Button>
          </>
        }
      />

      {readOnly && shown ? (
        <div style={{ marginBottom: 12 }}>
          <Notice tone="amber">
            {draft ? "Anda tidak punya izin mengubah draf ini." : `Versi aktif v${initial.active?.version} terkunci agar peserta yang berjalan tidak berubah.`}{" "}
            {!draft && canEdit ? <Button size="small" variant="primary" onClick={() => void makeDraft()}>Buat draf v{(initial.versions[0]?.version ?? 0) + 1} untuk mengubah</Button> : null}
          </Notice>
        </div>
      ) : null}

      <Panel aria-label="Editor alur" className={ed.editor}>
        <div className={ed.bar}>
          <div className={styles.row}>
            <StatusBadge tone={draft ? "amber" : pipelineTone(initial.pipeline.status)}>{draft ? `Draf v${draft.version}` : `Aktif v${initial.active?.version ?? "-"}`}</StatusBadge>
            <b>{def.steps.length} blok</b>
            <span className={ed.save} data-state={save.state} role="status" aria-live="polite">
              {saveText}
            </span>
            {save.state === "error" ? <Button size="small" onClick={() => void flush()}>Coba lagi</Button> : null}
            <StatusBadge tone={pipelineTone(initial.pipeline.status)}>{PIPELINE_STATUS_LABEL[initial.pipeline.status]}</StatusBadge>
          </div>
          <div className={styles.row}>
            {!readOnly ? (
              <div style={{ position: "relative" }}>
                <Button size="small" icon={<Plus size={14} aria-hidden="true" />} iconAfter={<ChevronDown size={14} aria-hidden="true" />} onClick={() => setMenu((m) => !m)} aria-haspopup="menu" aria-expanded={menu}>
                  Tambah blok
                </Button>
                {menu ? (
                  <ul className={ed.menu} role="menu" aria-label="Jenis blok">
                    {STEP_KINDS.map((k) => (
                      <li key={k} role="none">
                        <button type="button" role="menuitem" disabled={k === "trigger" && hasTrigger} onClick={() => addStep(k)}>
                          {stepKindIcon(k, 15)} {STEP_KIND_LABEL[k]}
                          {k === "trigger" && hasTrigger ? " (sudah ada)" : ""}
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : null}
            <IconBtn label="Urungkan" onClick={doUndo} disabled={undo.length === 0 || readOnly}><Undo2 size={16} aria-hidden="true" /></IconBtn>
            <IconBtn label="Ulangi" onClick={doRedo} disabled={redo.length === 0 || readOnly}><Redo2 size={16} aria-hidden="true" /></IconBtn>
            <span className={ed.vert} aria-hidden="true" />
            <IconBtn label="Perkecil" onClick={() => setZoom((z) => Math.max(0.4, Math.round((z - 0.1) * 10) / 10))}><Minus size={16} aria-hidden="true" /></IconBtn>
            <small aria-live="polite">{Math.round(zoom * 100)}%</small>
            <IconBtn label="Perbesar" onClick={() => setZoom((z) => Math.min(1.6, Math.round((z + 0.1) * 10) / 10))}><Plus size={16} aria-hidden="true" /></IconBtn>
            <IconBtn label="Sesuaikan kanvas" onClick={fit}><Maximize2 size={16} aria-hidden="true" /></IconBtn>
          </div>
        </div>

        <div className={ed.bench} ref={wbRef}>
          <FlowCanvas
            def={def}
            zoom={zoom}
            selected={selected}
            readOnly={readOnly}
            highlight={hl}
            bad={bad}
            label="Kanvas alur. Pilih blok lalu ubah di panel properti. Panah menggeser blok terpilih, Delete menghapus."
            onSelect={setSelected}
            onMove={(k, x, y) => patchStep(k, { x, y }, `m:${k}`)}
            onDelete={(k) => setDelKey(k)}
          />
          <aside className={ed.props} aria-label="Properti blok">
            {step ? (
              <>
                <div className={ed.propHead}>
                  <h2>Properti blok</h2>
                  <StatusBadge tone="gray">{STEP_KIND_LABEL[step.kind]}</StatusBadge>
                </div>
                <label className={styles.field}>
                  Pilih blok
                  <select value={step.step_key} onChange={(e) => focusStep(e.target.value)}>
                    {def.steps.map((s) => (
                      <option key={s.step_key} value={s.step_key}>{s.label}</option>
                    ))}
                  </select>
                </label>
                <label className={styles.field}>
                  Nama blok
                  <input disabled={readOnly} required maxLength={80} value={step.label} onChange={(e) => patchStep(step.step_key, { label: e.target.value })} />
                </label>
                <div className={ed.cfg}>
                  <ConfigForm
                    step={step}
                    options={initial.options}
                    disabled={readOnly}
                    onChange={(cfg) => {
                      const patch: Partial<StepDef> = { config: cfg };
                      if (step.kind === "wait" && /^Tunggu/.test(step.label)) {
                        const c = cfg as { mode?: string; amount?: number; unit?: string };
                        if (c.mode === "duration") patch.label = `Tunggu ${c.amount} ${c.unit === "minute" ? "menit" : c.unit === "hour" ? "jam" : "hari"}`;
                      }
                      patchStep(step.step_key, patch);
                    }}
                  />
                </div>
                {portsOf(step).map((p) => {
                  const to = def.edges.find((e) => e.from === step.step_key && e.port === p)?.to ?? "";
                  return (
                    <label key={p} className={styles.field}>
                      Tujuan {step.kind === "wait" && p === "next" ? "setelah jeda" : `“${PORT_LABEL[p]}”`}
                      <select disabled={readOnly} value={to} onChange={(e) => setEdge(step.step_key, p, e.target.value)} aria-invalid={!to}>
                        <option value="">Belum tersambung</option>
                        {def.steps.filter((s) => s.step_key !== step.step_key && s.kind !== "trigger").map((s) => (
                          <option key={s.step_key} value={s.step_key}>{s.label}</option>
                        ))}
                      </select>
                    </label>
                  );
                })}
                {!readOnly ? (
                  <>
                    <Button variant="primary" wide onClick={() => void flush().then(() => toast.show("Perubahan disimpan"))} disabled={save.state === "saving"}>
                      Simpan perubahan
                    </Button>
                    {connected.length > 0 && step.kind !== "end" ? (
                      <fieldset className={ed.insert}>
                        <legend>Sisipkan blok</legend>
                        <select aria-label="Sisipkan pada port" value={insPort || connected[0]} onChange={(e) => setInsPort(e.target.value)}>
                          {connected.map((p) => (
                            <option key={p} value={p}>Pada “{PORT_LABEL[p]}”</option>
                          ))}
                        </select>
                        <select aria-label="Jenis blok sisipan" value={insKind} onChange={(e) => setInsKind(e.target.value as StepKind)}>
                          {STEP_KINDS.filter((k) => k !== "trigger").map((k) => (
                            <option key={k} value={k}>{STEP_KIND_LABEL[k]}</option>
                          ))}
                        </select>
                        <Button wide icon={<Plus size={15} aria-hidden="true" />} onClick={() => addStep(insKind, { after: { from: step.step_key, port: (insPort || connected[0]) as Port } })}>
                          Sisipkan blok
                        </Button>
                      </fieldset>
                    ) : null}
                    <div className={styles.row} style={{ marginTop: 10 }}>
                      {step.kind !== "trigger" ? <Button size="small" icon={<Copy size={14} aria-hidden="true" />} onClick={() => duplicate(step.step_key)}>Duplikat</Button> : null}
                      <Button size="small" tone="danger" icon={<Trash2 size={14} aria-hidden="true" />} onClick={() => setDelKey(step.step_key)}>Hapus blok</Button>
                    </div>
                  </>
                ) : null}
              </>
            ) : (
              <>
                <div className={ed.propHead}>
                  <h2>Properti blok</h2>
                </div>
                <p>Pilih blok di kanvas atau dari daftar di bawah untuk melihat dan mengubah propertinya.</p>
              </>
            )}
            <div className={ed.issues} role="region" aria-label="Masalah validasi">
              <b>{errors.length === 0 ? "0 masalah" : `${errors.length} masalah`}</b>
              <ul>
                {issues.slice(0, 12).map((i, n) => (
                  <li key={`${i.code}-${n}`} data-level={i.level}>
                    <button type="button" onClick={() => focusStep(i.step_key)} disabled={!i.step_key}>
                      {i.message}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          </aside>
        </div>
      </Panel>

      <div style={{ marginTop: 12 }}>
        <Notice>
          {hl ? "Jalur hijau menunjukkan hasil simulasi terakhir. " : ""}Tidak ada pesan yang dikirim. Pemeriksaan izin, STOP dan status pembayaran selalu berlaku, juga dalam simulasi.
        </Notice>
      </div>

      <Panel title="Daftar blok" pad aria-label="Navigator langkah" className={ed.nav}>
        <ol className={styles.list}>
          {def.steps.map((s) => (
            <li key={s.step_key}>
              <button type="button" className={ed.navBtn} aria-current={selected === s.step_key} onClick={() => focusStep(s.step_key)}>
                {stepKindIcon(s.kind, 15)} <b>{s.label}</b> <small>{STEP_KIND_LABEL[s.kind]}</small>
              </button>
              <small>
                {portsOf(s).map((p) => `${PORT_LABEL[p]} → ${nodeLabel(def.edges.find((e) => e.from === s.step_key && e.port === p)?.to ?? "") || "belum tersambung"}`).join(" · ") || "Blok akhir"}
              </small>
            </li>
          ))}
        </ol>
      </Panel>

      <SimulateDialog id={id} open={simOpen} def={def} onClose={() => setSimOpen(false)} onShowPath={(h) => { setHl(h); setSimOpen(false); }} />

      {reviewOpen && shown ? (
        <ReviewDialog
          id={id}
          detail={initial}
          def={def}
          getRev={() => revRef.current}
          hasDraft={!!draft}
          canActivate={canActivate}
          localErrors={errors.length}
          onClose={() => setReviewOpen(false)}
          onFocus={focusStep}
          onChanged={() => { setReviewOpen(false); reload(); }}
          flush={flush}
        />
      ) : null}

      <Dialog open={delKey !== null} onClose={() => setDelKey(null)} title="Hapus blok">
        {delKey ? (
          <>
            <p>
              Blok “{nodeLabel(delKey)}” dihapus bersama {def.edges.filter((e) => e.to === delKey).length} garis masuk dan {def.edges.filter((e) => e.from === delKey).length} garis keluar. Port yang tadinya menuju blok ini menjadi belum tersambung dan harus diperbaiki sebelum aktivasi.
            </p>
            <div className={styles.actions}>
              <Button onClick={() => setDelKey(null)}>Batal</Button>
              <Button variant="primary" tone="danger" onClick={() => removeStep(delKey)}>Hapus blok</Button>
            </div>
          </>
        ) : null}
      </Dialog>

      <Dialog open={conflict} onClose={() => setConflict(false)} title="Draf diubah di tempat lain">
        <p>Revisi draf sudah berubah dari layar atau perangkat lain. Draf di server tidak ditimpa. Pilih cara melanjutkan:</p>
        <ul style={{ margin: "10px 0 0 18px" }}>
          <li><b>Muat versi terbaru</b>: perubahan lokal yang belum tersimpan dibuang.</li>
          <li><b>Simpan salinan</b>: perubahan lokal disimpan sebagai draf alur baru.</li>
        </ul>
        <div className={styles.actions}>
          <Button onClick={() => setConflict(false)}>Tutup</Button>
          <Button onClick={() => void saveCopy()}>Simpan salinan</Button>
          <Button variant="primary" onClick={() => { setConflict(false); reload(); }}>Muat versi terbaru</Button>
        </div>
      </Dialog>

      <CreatePipelineDialog open={createOpen} onClose={() => setCreateOpen(false)} list={list} />
    </>
  );
}

function IconBtn({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: React.ReactNode }) {
  return (
    <button type="button" className={ed.icon} aria-label={label} title={label} onClick={onClick} disabled={disabled}>
      {children}
    </button>
  );
}

// ---- Simulasi ----

function SimulateDialog({ id, open, def, onClose, onShowPath }: { id: string; open: boolean; def: Definition; onClose: () => void; onShowPath: (h: Highlight) => void }) {
  const [scenario, setScenario] = useState<string>("baseline");
  const [res, setRes] = useState<SimResultDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function run() {
    setBusy(true);
    setErr(null);
    try {
      const r = await mutate<SimResultDto>(`/api/v1/pipelines/${id}/simulate`, "POST", {
        scenario,
        definition: { steps: def.steps.map((s) => ({ step_key: s.step_key, kind: s.kind, label: s.label, x: s.x, y: s.y, config: s.config })), edges: def.edges },
      });
      setRes(r);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const sc = SCENARIO_LABEL[scenario as keyof typeof SCENARIO_LABEL];
  return (
    <Dialog open={open} onClose={onClose} title="Hasil simulasi" size="lg" fullOnMobile>
      <label className={styles.field}>
        Skenario
        <select value={scenario} onChange={(e) => { setScenario(e.target.value); setRes(null); }}>
          {SCENARIO_IDS.map((s) => (
            <option key={s} value={s}>{SCENARIO_LABEL[s].label}</option>
          ))}
        </select>
      </label>
      {sc ? <p className={styles.mini} style={{ marginTop: 6 }}>{sc.description}</p> : null}
      <div className={styles.actions} style={{ marginTop: 10 }}>
        <Button variant="primary" onClick={() => void run()} disabled={busy} icon={<Play size={15} aria-hidden="true" />}>
          {busy ? "Menjalankan…" : "Jalankan simulasi"}
        </Button>
      </div>
      {err ? <Notice tone="red" live>{err}</Notice> : null}
      {res ? (
        <div style={{ marginTop: 14 }}>
          <Notice live>Jam virtual. {res.result.outbound_calls} panggilan keluar: tidak ada pesan yang dikirim dan tidak ada perubahan CRM.</Notice>
          <p style={{ margin: "12px 0 6px" }}>
            <b>Hasil akhir:</b> {res.result.final.reason}
          </p>
          <ol className={ed.timeline} aria-label="Linimasa simulasi">
            {res.result.timeline.map((t, i) => (
              <li key={i} data-type={t.type}>
                <span className={ed.min}>+{Math.round(t.minute)} mnt</span> {t.text}
              </li>
            ))}
          </ol>
          {res.result.messages.length > 0 ? (
            <>
              <h3 style={{ margin: "14px 0 6px" }}>Pratinjau pesan (tidak dikirim)</h3>
              {res.result.messages.map((m, i) => (
                <p key={i} className={ed.msg}>“{m.text}”</p>
              ))}
            </>
          ) : (
            <p style={{ marginTop: 12 }}>Tidak ada pesan yang akan keluar pada skenario ini.</p>
          )}
          <div className={styles.actions}>
            <Button
              variant="primary"
              onClick={() =>
                onShowPath({ steps: new Set(res.result.path.steps), edges: new Set(res.result.path.edges.map((e) => `${e.from}:${e.port}`)) })
              }
            >
              Lihat jalur
            </Button>
          </div>
        </div>
      ) : null}
    </Dialog>
  );
}

// ---- Tinjau dan aktifkan ----

interface ReviewProps {
  id: string;
  detail: PipelineDetail;
  def: Definition;
  getRev: () => number;
  hasDraft: boolean;
  canActivate: boolean;
  localErrors: number;
  onClose: () => void;
  onFocus: (k: string | null) => void;
  onChanged: () => void;
  flush: () => Promise<boolean>;
}

function ReviewDialog({ id, detail, def, hasDraft, canActivate, onClose, onFocus, onChanged, flush, getRev }: ReviewProps) {
  const toast = useToast();
  const keyRef = useRef(newIdempotencyKey());
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [issues, setIssues] = useState<Issue[]>([]);
  const diff = useMemo(() => diffDefinitions(detail.active?.definition ?? null, def), [detail.active, def]);
  const active = detail.versions.find((v) => v.status === "active");
  const local = useMemo(() => validateDefinition(def), [def]);
  const all = [...local, ...issues.filter((i) => !local.some((l) => l.code === i.code && l.step_key === i.step_key))];

  async function activate() {
    if (busy) return;
    setBusy(true);
    setErr(null);
    setIssues([]);
    try {
      const ok = await flush();
      if (!ok) throw new Error("Perubahan terakhir belum tersimpan. Coba lagi sebentar lagi.");
      const r = await mutate<{ version: number; participants_in_previous?: number }>(`/api/v1/pipelines/${id}/activate`, "POST", { revision: getRev(), reason: reason || undefined }, { "Idempotency-Key": keyRef.current });
      toast.show(`Versi ${r.version} diaktifkan. ${r.participants_in_previous ? `${r.participants_in_previous} peserta tetap di versi lama.` : ""}`);
      onChanged();
    } catch (e) {
      const m = e as MutationError;
      setErr(m.message);
      if (m.info?.issues) setIssues(m.info.issues as Issue[]);
    } finally {
      setBusy(false);
    }
  }

  const errorsAll = all.filter((i) => i.level === "error");
  return (
    <Dialog open onClose={onClose} title="Tinjau versi" size="lg" fullOnMobile>
      <p>
        {hasDraft ? `Draf v${detail.draft!.version} akan menggantikan` : "Versi aktif saat ini"}
        {active ? ` versi aktif v${active.version}` : " (belum ada versi aktif)"} untuk kejadian baru. Peserta yang sedang menunggu tetap memakai versi asalnya.
      </p>

      <h3 style={{ margin: "14px 0 6px" }}>Perubahan</h3>
      {hasDraft ? (
        <ul className={styles.list}>
          {diff.timers.map((t) => (<li key={t}><div><b>Jeda</b><small>{t}</small></div></li>))}
          {diff.added.length ? <li><div><b>Blok baru</b><small>{diff.added.join(", ")}</small></div></li> : null}
          {diff.removed.length ? <li><div><b>Blok dihapus</b><small>{diff.removed.join(", ")}</small></div></li> : null}
          {diff.changed.length ? <li><div><b>Blok diubah</b><small>{diff.changed.join(", ")}</small></div></li> : null}
          {diff.edgesChanged ? <li><div><b>Garis</b><small>{diff.edgesChanged} perubahan sambungan</small></div></li> : null}
          {!diff.timers.length && !diff.added.length && !diff.removed.length && !diff.changed.length && !diff.edgesChanged ? <li><small>Tidak ada perubahan dibanding versi aktif.</small></li> : null}
        </ul>
      ) : (
        <p>Tidak ada draf. Buat draf dari editor untuk mengubah alur.</p>
      )}

      <h3 style={{ margin: "14px 0 6px" }}>Versi dan peserta</h3>
      <ul className={styles.list}>
        {detail.versions.map((v) => (
          <li key={v.id}>
            <div><b>Versi {v.version}</b><small>{v.status === "active" ? "Aktif" : v.status === "draft" ? "Draf" : "Lama"}</small></div>
            <small>{v.participants.running} berjalan · {v.participants.done} selesai · {v.participants.cancelled} batal</small>
          </li>
        ))}
      </ul>

      <h3 style={{ margin: "14px 0 6px" }}>Validasi</h3>
      {errorsAll.length === 0 ? (
        <Notice tone="info">Tidak ada masalah. Versi ini dapat diaktifkan.</Notice>
      ) : (
        <ul className={ed.issueList} aria-label="Masalah yang harus diperbaiki">
          {errorsAll.map((i, n) => (
            <li key={n}>
              <button type="button" onClick={() => onFocus(i.step_key)} disabled={!i.step_key}>{i.message}</button>
            </li>
          ))}
        </ul>
      )}
      {err ? (
        <div style={{ marginTop: 12 }}>
          <Notice tone="red" live>{err}</Notice>
        </div>
      ) : null}

      {hasDraft && canActivate ? (
        <>
          <label className={styles.field}>
            Catatan perubahan (opsional)
            <textarea maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
          <div className={styles.actions}>
            <Button onClick={onClose}>Tutup</Button>
            <Button variant="primary" disabled={busy || errorsAll.length > 0} onClick={() => void activate()}>
              {busy ? "Mengaktifkan…" : `Aktifkan versi ${detail.draft!.version}`}
            </Button>
          </div>
        </>
      ) : (
        <p style={{ marginTop: 12 }} className={styles.mini}>
          {hasDraft ? "Hanya pemilik berwenang yang dapat mengaktifkan versi." : ""}
        </p>
      )}
      {canActivate ? (
        <div style={{ marginTop: 16, paddingTop: 14, borderTop: "1px solid #edf0ee" }}>
          <h3 style={{ marginBottom: 8 }}>Kendali alur</h3>
          <PipelineControls pipeline={{ id, status: detail.pipeline.status }} versions={detail.versions} onChanged={onChanged} />
          <p className={styles.mini} style={{ marginTop: 8 }}>
            Jeda, lanjut, batal dan pemulihan versi memakai konfirmasi tersendiri. <Link href={`/pipeline/${id}/pantau`}>Buka Pantau</Link>
          </p>
        </div>
      ) : null}
    </Dialog>
  );
}

