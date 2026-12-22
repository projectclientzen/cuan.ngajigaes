"use client";

import "@/features/zod-tanpa-jit";
import { ArrowLeft, Ban, MessageCircle, Plus, ShieldAlert, X } from "lucide-react";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import { MANUAL_STAGES, stageAllowed } from "@/domain/pipeline/config";
import { Button, Dialog, EmptyState, Notice, Panel, Skeleton, StatusBadge, useToast } from "@/components/ui";
import { fmtDateTime, rp } from "@/domain/format";
import { useApi } from "@/features/api";
import styles from "@/features/crm/crm.module.css";
import { CONSENT_LABEL, consentTone, STAGE_LABEL, stageLabel, stageTone, STATE_LABEL, stateTone, TASK_KIND_LABEL } from "@/features/crm/labels";
import { mutate, type MutationError } from "@/features/crm/mutate";
import { LoadError } from "@/features/ui";
import type { ContactDetail, CrmOptions, DealRow } from "@/types/crm";

export function ContactDetailView({ id, canWrite, canPrivacy = false, canDemo = false }: { id: string; canWrite: boolean; canPrivacy?: boolean; canDemo?: boolean }) {
  const { data, error, loading, reload } = useApi<ContactDetail>(`/api/v1/contacts/${id}`, { revalidateOn: ["contact", "order", "payment", "pipeline"] });
  const toast = useToast();
  const [stop, setStop] = useState(false);
  const [privacy, setPrivacy] = useState(false);
  const [taskOpen, setTaskOpen] = useState(false);
  const [moving, setMoving] = useState<DealRow | null>(null);
  const [tag, setTag] = useState("");
  const [tagErr, setTagErr] = useState<string | null>(null);

  if (error) {
    return (
      <>
        <BackLink />
        <LoadError error={error} onRetry={reload} what="profil kontak ini" />
      </>
    );
  }
  if (loading || !data) {
    return (
      <>
        <BackLink />
        <Panel pad aria-label="Memuat kontak">
          <Skeleton width="40%" height={28} />
          <div style={{ height: 12 }} />
          <Skeleton width="70%" height={14} />
        </Panel>
      </>
    );
  }
  const c = data.contact;
  const revoked = data.consent.marketing === "revoked";

  async function changeTag(name: string, op: "add" | "remove") {
    setTagErr(null);
    try {
      await mutate(`/api/v1/contacts/${id}/tags`, op === "add" ? "POST" : "DELETE", { name });
      if (op === "add") setTag("");
      reload();
    } catch (e) {
      setTagErr((e as Error).message);
    }
  }

  async function completeTask(taskId: string) {
    try {
      await mutate(`/api/v1/tasks/${taskId}`, "PATCH", { status: "done" });
      toast.show("Tugas ditandai selesai");
      reload();
    } catch (e) {
      toast.show((e as Error).message);
    }
  }

  async function simulateReply() {
    try {
      await mutate("/api/v1/demo/crm", "POST", { action: "reply", contact_id: id });
      toast.show("Balasan disimulasikan. Tugas Balas pelanggan ada di daftar tugas.");
      reload();
    } catch (e) {
      toast.show((e as Error).message);
    }
  }

  return (
    <>
      <BackLink />
      <Panel pad aria-label="Profil kontak">
        <div className={styles.head}>
          <span className={`${styles.avatar} ${styles.avatarLg}`} aria-hidden="true">
            {c.initials}
          </span>
          <div style={{ minWidth: 0, flex: 1 }}>
            <h1 style={{ fontSize: 28 }}>{c.name ?? "Identitas disembunyikan"}</h1>
            <p className={styles.mini}>
              Pelanggan sejak {fmtDateTime(c.first_seen)} · PIC {c.owner?.name ?? "belum ditugaskan"}
              {c.identity_level === "masked" ? " · identitas tersamarkan" : ""}
            </p>
            <div className={styles.chips} aria-label="Tag kontak">
              {data.tags.length === 0 ? <small>Belum ada tag</small> : null}
              {data.tags.map((t) => (
                <span key={t} className={styles.chip}>
                  {t}
                  {canWrite ? (
                    <button type="button" aria-label={`Hapus tag ${t}`} onClick={() => void changeTag(t, "remove")}>
                      <X size={13} aria-hidden="true" />
                    </button>
                  ) : null}
                </span>
              ))}
            </div>
            {canWrite ? (
              <form
                className={styles.inline}
                onSubmit={(e: FormEvent) => {
                  e.preventDefault();
                  if (tag.trim()) void changeTag(tag.trim().toLowerCase(), "add");
                }}
              >
                <input aria-label="Tag baru" placeholder="Tambah tag (mis. vip)" value={tag} onChange={(e) => setTag(e.target.value)} maxLength={40} style={{ maxWidth: 240 }} />
                <Button size="small" type="submit" icon={<Plus size={14} aria-hidden="true" />}>
                  Tambah
                </Button>
              </form>
            ) : null}
            {tagErr ? <p className={styles.err}>{tagErr}</p> : null}
          </div>
        </div>
      </Panel>

      <div className={styles.cols} style={{ marginTop: "var(--gap)" }}>
        <div className={styles.col}>
          <Panel title="Peluang" pad>
            {data.deals.length === 0 ? (
              <EmptyState message="Belum ada peluang untuk kontak ini." />
            ) : (
              <ul className={styles.list}>
                {data.deals.slice(0, 8).map((d) => (
                  <li key={d.id}>
                    <div>
                      <b>
                        {d.kind_label}
                        {d.target_product ? ` · ${d.target_product}` : ""}
                      </b>
                      <small>
                        Order asal: {d.origin_order ?? "tidak ada (akuisisi)"} · Order hasil: {d.result_order ? `${d.result_order}${d.result_paid ? " (lunas)" : " (belum lunas)"}` : "belum ada"}
                      </small>
                      <small>
                        Nilai potensi {rp(Number(d.potential))}
                        {d.pipeline ? ` · ${d.pipeline}` : ""}
                        {d.loss_reason ? ` · ${d.loss_reason}` : ""}
                      </small>
                      {d.link?.state === "linked" ? (
                        <small data-testid="deal-link">
                          Tertaut ke order tujuan {d.result_order} (terverifikasi){d.actual_value !== null ? ` · nilai aktual ${rp(Number(d.actual_value))}` : ""}
                        </small>
                      ) : null}
                      {d.link?.state === "ambiguous" ? (
                        <small data-testid="deal-link" style={{ fontWeight: 600 }}>
                          Perlu tinjau: {d.link.candidates.length > 1 ? `${d.link.candidates.length} kandidat order (${d.link.candidates.join(", ")})` : `kandidat order ${d.link.candidates.join(", ")}`}. {d.link.reason_text}
                        </small>
                      ) : null}
                    </div>
                    <div className={styles.right}>
                      <StatusBadge tone={stageTone(d.stage)}>{stageLabel(d.stage)}</StatusBadge>
                      {canWrite && d.stage !== "menang" ? (
                        <div style={{ marginTop: 6 }}>
                          <Button size="small" onClick={() => setMoving(d)}>
                            Pindahkan tahap
                          </Button>
                        </div>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <Panel title="Riwayat" pad>
            {data.timeline.length === 0 ? (
              <EmptyState message="Belum ada riwayat." />
            ) : (
              <ol className={styles.timeline}>
                {data.timeline.slice(0, 25).map((t, i) => (
                  <li key={`${t.at}-${i}`}>
                    <time dateTime={t.at}>{fmtDateTime(t.at)}</time>
                    {t.text}
                  </li>
                ))}
              </ol>
            )}
          </Panel>

          <Panel title="Pembelian" pad action={<small>{data.purchases.paid_orders} order lunas · {rp(Number(data.purchases.total_spent))}</small>}>
            <ul className={styles.list}>
              {data.purchases.orders.slice(0, 8).map((o) => (
                <li key={o.id}>
                  <div>
                    <b>{o.external_id}</b>
                    <small>{fmtDateTime(o.ordered_at)}</small>
                  </div>
                  <div className={styles.right}>
                    <b>{rp(Number(o.total))}</b>
                    <small>{o.paid_at ? "Lunas" : "Belum lunas"}</small>
                  </div>
                </li>
              ))}
            </ul>
          </Panel>
        </div>

        <div className={styles.col}>
          <Panel title="Izin komunikasi" pad>
            <ul className={styles.list}>
              <li>
                <div>
                  <b>Promosi</b>
                  <small>Berlaku sesuai catatan izin terbaru per tujuan</small>
                </div>
                <StatusBadge tone={consentTone(data.consent.marketing)}>{CONSENT_LABEL[data.consent.marketing]}</StatusBadge>
              </li>
              <li>
                <div>
                  <b>Transaksional</b>
                  <small>Pengingat dan informasi order</small>
                </div>
                <StatusBadge tone={consentTone(data.consent.transactional)}>{CONSENT_LABEL[data.consent.transactional]}</StatusBadge>
              </li>
            </ul>
            {canWrite ? (
              <div style={{ marginTop: 12 }}>
                <Button tone="danger" icon={<Ban size={16} aria-hidden="true" />} disabled={revoked} onClick={() => setStop(true)}>
                  {revoked ? "Pesan sudah dihentikan" : "Hentikan pesan"}
                </Button>
              </div>
            ) : null}
            {canDemo ? (
              <div style={{ marginTop: 8 }}>
                <Button icon={<MessageCircle size={16} aria-hidden="true" />} onClick={() => void simulateReply()}>
                  Simulasikan balasan WA
                </Button>
              </div>
            ) : null}
            {canPrivacy ? (
              <div style={{ marginTop: 8 }}>
                <Button icon={<ShieldAlert size={16} aria-hidden="true" />} onClick={() => setPrivacy(true)} data-testid="btn-data-pribadi">
                  Koreksi atau hapus data
                </Button>
              </div>
            ) : null}
            <h3 style={{ marginTop: 18, fontSize: 14 }}>Histori persetujuan</h3>
            <ul className={styles.list}>
              {data.consent.history.length === 0 ? <li><small>Belum ada bukti izin. Nomor tanpa bukti tidak masuk antrean otomatis.</small></li> : null}
              {data.consent.history.slice(0, 6).map((h) => (
                <li key={h.id}>
                  <div>
                    <b>{h.status === "revoked" ? "Dicabut" : "Diberikan"} · {h.purpose === "marketing" ? "promosi" : "transaksional"}</b>
                    <small>
                      {fmtDateTime(h.recorded_at)} · {h.source} · bukti {h.has_proof ? "tersimpan" : "tidak ada"}
                    </small>
                  </div>
                </li>
              ))}
            </ul>
          </Panel>

          <Panel title="Produk dimiliki" pad>
            {data.ownership.length === 0 ? (
              <EmptyState message="Belum memiliki produk." />
            ) : (
              <ul className={styles.list}>
                {data.ownership.map((p) => (
                  <li key={p.product_id}>
                    <div>
                      <b>{p.name}</b>
                      <small>{p.via_bundle ? `Lewat bundel ${p.via_bundle.name ?? ""}` : `Dibeli di order ${p.order_external_id ?? ""}`}</small>
                    </div>
                    {p.via_bundle ? <StatusBadge tone="blue">Bundel</StatusBadge> : null}
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <Panel title="Tugas" pad action={canWrite ? <Button size="small" onClick={() => setTaskOpen(true)}>Tambah tugas</Button> : undefined}>
            {data.tasks.length === 0 ? (
              <EmptyState message="Tidak ada tugas." />
            ) : (
              <ul className={styles.list}>
                {data.tasks.slice(0, 8).map((t) => (
                  <li key={t.id}>
                    <div>
                      <b>{t.title}</b>
                      <small>
                        {TASK_KIND_LABEL[t.kind] ?? t.kind} · {t.assignee?.name ?? "belum ditugaskan"}
                        {t.due_at ? ` · tenggat ${fmtDateTime(t.due_at)}` : ""}
                      </small>
                      {t.note ? <small>Alasan: {t.note}</small> : null}
                    </div>
                    {t.status === "open" && canWrite ? (
                      <Button size="small" onClick={() => void completeTask(t.id)}>
                        Selesai
                      </Button>
                    ) : (
                      <StatusBadge tone={t.status === "done" ? "green" : "gray"}>{t.status === "done" ? "Selesai" : "Batal"}</StatusBadge>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <Panel title="Pemantauan alur" pad>
            {data.monitoring.length === 0 ? (
              <EmptyState message="Tidak sedang mengikuti alur." />
            ) : (
              <ul className={styles.list}>
                {data.monitoring.slice(0, 6).map((m) => (
                  <li key={m.token_id}>
                    <div>
                      <b>
                        {m.pipeline} · v{m.version}
                      </b>
                      <small>{m.step}</small>
                      <small>{m.reason}</small>
                    </div>
                    <StatusBadge tone={stateTone(m.state)}>{STATE_LABEL[m.state] ?? m.state}</StatusBadge>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      </div>

      <StopDialog id={id} open={stop} onClose={() => setStop(false)} onDone={() => { setStop(false); toast.show("Pesan dihentikan. Izin promosi dicabut."); reload(); }} />
      {canPrivacy ? <PrivacyDialog id={id} open={privacy} onClose={() => setPrivacy(false)} onDone={(erased) => { setPrivacy(false); toast.show(erased ? "Data pelanggan dihapus. Angka keuangan dan bukti opt-out tetap disimpan." : "Data pelanggan dikoreksi."); reload(); }} /> : null}
      <TaskDialog id={id} open={taskOpen} onClose={() => setTaskOpen(false)} onDone={() => { setTaskOpen(false); toast.show("Tugas dibuat"); reload(); }} />
      {moving ? <StageDialog deal={moving} onClose={() => setMoving(null)} onDone={() => { setMoving(null); toast.show("Tahap peluang diperbarui"); reload(); }} /> : null}
    </>
  );
}

function BackLink() {
  return (
    <p style={{ marginBottom: 14 }}>
      <Link href="/kontak" style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
        <ArrowLeft size={15} aria-hidden="true" /> Kembali ke daftar kontak
      </Link>
    </p>
  );
}

function StopDialog({ id, open, onClose, onDone }: { id: string; open: boolean; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      await mutate(`/api/v1/contacts/${id}/opt-out`, "POST", { reason });
      setReason("");
      onDone();
    } catch (x) {
      // Tidak ada sukses lokal palsu: kegagalan tampil menetap dengan jalur eskalasi.
      setErr((x as MutationError).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open={open} onClose={onClose} title="Hentikan pesan">
      <form onSubmit={submit}>
        <p>Izin promosi dicabut, semua alur yang masih bisa mengirim pesan ke kontak ini dibatalkan, dan alasan dicatat. Status berubah setelah server mengonfirmasi.</p>
        <label className={styles.field}>
          Alasan
          <textarea required minLength={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Mis. pelanggan membalas STOP" />
        </label>
        {err ? (
          <div style={{ marginTop: 12 }}>
            <Notice tone="red" live>
              {err} Jika berlanjut, hubungi pemilik agar nomor diblokir manual dan antrean diperiksa.
            </Notice>
          </div>
        ) : null}
        <div className={styles.actions}>
          <Button onClick={onClose}>Batal</Button>
          <Button type="submit" variant="primary" tone="danger" disabled={busy || reason.trim().length < 3}>
            {busy ? "Menghentikan…" : "Hentikan pesan"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function PrivacyDialog({ id, open, onClose, onDone }: { id: string; open: boolean; onClose: () => void; onDone: (erased: boolean) => void }) {
  const [kind, setKind] = useState<"correct" | "erase">("correct");
  const [name, setName] = useState("");
  const [reason, setReason] = useState("");
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const valid = reason.trim().length >= 10 && (kind === "correct" ? name.trim().length > 0 : sure);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || !valid) return;
    setBusy(true);
    setErr(null);
    try {
      await mutate("/api/v1/privacy/requests", "POST", kind === "correct" ? { contact_id: id, kind, reason: reason.trim(), display_name: name.trim() } : { contact_id: id, kind, reason: reason.trim() });
      setReason("");
      setName("");
      setSure(false);
      onDone(kind === "erase");
    } catch (x) {
      setErr((x as MutationError).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open={open} onClose={onClose} title="Koreksi atau hapus data pelanggan">
      <form onSubmit={submit}>
        <label className={styles.field}>
          Tindakan
          <select value={kind} onChange={(e) => setKind(e.target.value as "correct" | "erase")}>
            <option value="correct">Koreksi nama</option>
            <option value="erase">Hapus data pribadi pelanggan</option>
          </select>
        </label>
        {kind === "correct" ? (
          <label className={styles.field}>
            Nama yang benar
            <input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} required />
          </label>
        ) : (
          <>
            <p>Nama, nomor, email, catatan tugas, alasan, dan isi event mentah pelanggan ini dikosongkan. Order dan angka keuangan, riwayat izin, serta blokir nomor opt-out tetap disimpan. Tidak bisa dibatalkan.</p>
            <label style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 12, fontSize: 13 }}>
              <input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} style={{ width: 18, height: 18, flex: "none", margin: 0 }} />
              Saya paham penghapusan ini tidak bisa dibatalkan
            </label>
          </>
        )}
        <label className={styles.field}>
          Alasan (minimal 10 karakter, tanpa nomor atau data pribadi)
          <textarea required minLength={10} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Mis. permintaan pelanggan lewat email, tanggal 17 Desember" />
        </label>
        {err ? (
          <div style={{ marginTop: 12 }}>
            <Notice tone="red" live>
              {err}
            </Notice>
          </div>
        ) : null}
        <div className={styles.actions}>
          <Button onClick={onClose}>Batal</Button>
          <Button type="submit" variant={kind === "erase" ? undefined : "primary"} tone={kind === "erase" ? "danger" : undefined} disabled={busy || !valid}>
            {busy ? "Memproses…" : kind === "erase" ? "Hapus data" : "Simpan koreksi"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function TaskDialog({ id, open, onClose, onDone }: { id: string; open: boolean; onClose: () => void; onDone: () => void }) {
  const opts = useApi<CrmOptions>(open ? "/api/v1/crm/options" : null);
  const [title, setTitle] = useState("");
  const [due, setDue] = useState("");
  const [assignee, setAssignee] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      await mutate("/api/v1/tasks", "POST", {
        contact_id: id,
        title,
        ...(due ? { due_at: new Date(due).toISOString() } : {}),
        ...(assignee ? { assignee_id: assignee } : {}),
      });
      setTitle("");
      setDue("");
      onDone();
    } catch (x) {
      setErr((x as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open={open} onClose={onClose} title="Tambah tugas">
      <form onSubmit={submit}>
        <label className={styles.field}>
          Judul tugas
          <input required maxLength={160} value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label className={styles.field}>
          Tenggat
          <input type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} />
        </label>
        <label className={styles.field}>
          PIC
          <select value={assignee} onChange={(e) => setAssignee(e.target.value)}>
            <option value="">Belum ditugaskan</option>
            {opts.data?.users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </select>
        </label>
        {err ? <span className={styles.err}>{err}</span> : null}
        <div className={styles.actions}>
          <Button onClick={onClose}>Batal</Button>
          <Button type="submit" variant="primary" disabled={busy || !title.trim()}>
            Simpan tugas
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function StageDialog({ deal, onClose, onDone }: { deal: DealRow; onClose: () => void; onDone: () => void }) {
  const choices = MANUAL_STAGES.filter((s) => s !== deal.stage && stageAllowed(deal.kind, s));
  const [stage, setStage] = useState<string>(choices[0] ?? "hilang");
  const [reason, setReason] = useState("");
  const [loss, setLoss] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      await mutate(`/api/v1/deals/${deal.id}/stage`, "POST", { stage, reason, ...(stage === "hilang" ? { loss_reason: loss } : {}) });
      onDone();
    } catch (x) {
      setErr((x as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open onClose={onClose} title="Pindahkan tahap peluang">
      <form onSubmit={submit}>
        <p>Status lunas dilindungi: tahap menang hanya berubah lewat bukti pembayaran, tidak bisa dipilih di sini.</p>
        <label className={styles.field}>
          Tahap baru
          <select value={stage} onChange={(e) => setStage(e.target.value)}>
            {choices.map((s) => (
              <option key={s} value={s}>
                {STAGE_LABEL[s]}
              </option>
            ))}
          </select>
        </label>
        {stage === "hilang" ? (
          <label className={styles.field}>
            Alasan ditutup
            <input required value={loss} onChange={(e) => setLoss(e.target.value)} maxLength={200} />
          </label>
        ) : null}
        <label className={styles.field}>
          Alasan perpindahan
          <textarea required minLength={3} maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />
        </label>
        {err ? <span className={styles.err}>{err}</span> : null}
        <div className={styles.actions}>
          <Button onClick={onClose}>Batal</Button>
          <Button type="submit" variant="primary" disabled={busy || reason.trim().length < 3}>
            Pindahkan
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
