"use client";

import { useId, useState, type FormEvent } from "react";
import { Button, Dialog, Notice, Panel, PanelSkeleton, Row, useToast } from "@/components/ui";
import { useApi } from "@/features/api";
import { MutationError, mutate } from "@/features/crm/mutate";
import { LoadError } from "@/features/ui";
import { RealSendBadge } from "@/features/woowa/RealSendBadge";
import styles from "@/features/woowa/woowa.module.css";
import type { PipelineList } from "@/types/crm";
import type { MapListDto } from "@/types/product-map";
import type { LiveStatusDto, PolicyDto } from "@/types/woowa";

const hh = (h: number) => `${String(h).padStart(2, "0")}.00`;
const errorText = (e: unknown) => (e instanceof MutationError ? e.message : "Gagal menyimpan. Muat ulang lalu periksa.");

/** B7: jam kirim dan batas pesan layanan, plus nomor uji internal. Hanya pemilik yang menyimpan. */
export function SendRulesPanel({ canWrite }: { canWrite: boolean }) {
  const { data, error, reload } = useApi<PolicyDto>("/api/v1/woowa/policy");
  if (error) return <LoadError error={error} onRetry={reload} what="aturan kirim WhatsApp" />;
  if (!data) return <PanelSkeleton height={260} label="Memuat aturan kirim" />;
  return <RulesForm key={JSON.stringify(data)} data={data} canWrite={canWrite} onSaved={reload} />;
}

function RulesForm({ data, canWrite, onSaved }: { data: PolicyDto; canWrite: boolean; onSaved: () => void }) {
  const id = useId();
  const toast = useToast();
  const [endHour, setEndHour] = useState(data.service.end_hour);
  const [skip, setSkip] = useState(data.service.skip_daily_limit);
  const [max, setMax] = useState(String(data.service.max_reminders_per_event ?? ""));
  const [numbers, setNumbers] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    const list = numbers.split(/[\n,;]+/).map((n) => n.trim()).filter(Boolean);
    try {
      await mutate("/api/v1/woowa/policy", "PUT", { service: { end_hour: endHour, skip_daily_limit: skip, max_reminders_per_event: max ? Number(max) : null }, ...(list.length ? { internal_numbers: list } : {}) });
      toast.show("Aturan kirim disimpan");
      setNumbers("");
      onSaved();
    } catch (e2) {
      setErr(errorText(e2));
    } finally {
      setBusy(false);
    }
  }
  const p = data.promotion;
  return (
    <Panel pad title="Aturan kirim WhatsApp">
      <Row label="Pesan promosi" sub="Broadcast, penawaran, pengingat bayar dan checkout" value={`${hh(p.start_hour)}-${hh(p.end_hour)}`} />
      <Row label="Batas promosi" value={`${p.max_auto_per_24h} otomatis/24 jam · ${p.max_promo_per_7d} promosi/7 hari`} />
      <form onSubmit={submit} noValidate>
        <label className={styles.field} htmlFor={`${id}-h`}>
          Jam akhir pesan layanan (akses produk, pengingat acara, pascabeli)
          <select id={`${id}-h`} value={endHour} disabled={!canWrite} onChange={(e) => setEndHour(Number(e.target.value) as 18 | 21)}>
            <option value={18}>18.00 (bawaan)</option>
            <option value={21}>21.00</option>
          </select>
        </label>
        <div className={styles.checks}>
          <label><input type="checkbox" checked={skip} disabled={!canWrite} onChange={(e) => setSkip(e.target.checked)} /> Pesan layanan tidak dihitung dalam batas 1 otomatis/24 jam</label>
        </div>
        <label className={styles.field} htmlFor={`${id}-m`}>
          Maksimal pengingat per acara
          <select id={`${id}-m`} value={max} disabled={!canWrite} onChange={(e) => setMax(e.target.value)}>
            <option value="">Tanpa batas khusus (bawaan)</option>
            <option value="1">1</option>
            <option value="2">2</option>
            <option value="3">3</option>
          </select>
        </label>
        <label className={styles.field} htmlFor={`${id}-n`}>
          Nomor uji internal (hanya nomor tim sendiri)
          <textarea id={`${id}-n`} value={numbers} disabled={!canWrite} onChange={(e) => setNumbers(e.target.value)} placeholder="Satu nomor per baris" />
          <span className={styles.hint}>{data.internal_numbers.length ? `Tercatat: ${data.internal_numbers.join(", ")}. Isi untuk mengganti seluruh daftar.` : "Belum ada nomor tercatat."}</span>
        </label>
        {err ? <span className={styles.err} role="alert">{err}</span> : null}
        <Notice>{`Tidak bisa dilonggarkan: STOP/opt-out, dan tidak ada kirim antara ${hh(data.quiet.from_hour)} dan ${hh(data.quiet.to_hour)}.`}</Notice>
        {canWrite ? <Button type="submit" wide disabled={busy}>{busy ? "Menyimpan…" : "Simpan aturan"}</Button> : <small className={styles.muted}>Hanya pemilik yang dapat mengubah.</small>}
      </form>
    </Panel>
  );
}

/** B9: saklar "Kirim nyata" per alur. Bawaan mati; wajib uji internal berhasil dulu. */
export function RealSendPanel({ canWrite }: { canWrite: boolean }) {
  const id = useId();
  const toast = useToast();
  const live = useApi<LiveStatusDto>("/api/v1/woowa/live");
  const pipes = useApi<PipelineList>("/api/v1/pipelines");
  const maps = useApi<MapListDto>("/api/v1/product-maps");
  const [number, setNumber] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: "info" | "red"; text: string } | null>(null);
  const [confirm, setConfirm] = useState<{ key: string; name: string } | null>(null);

  if (live.error) return <LoadError error={live.error} onRetry={live.reload} what="saklar kirim nyata" />;
  if (!live.data) return <PanelSkeleton height={220} label="Memuat saklar kirim" />;
  const s = live.data;
  const flows = [
    { key: "postpurchase", name: "Pascabeli" },
    ...(pipes.data?.pipelines ?? []).map((p) => ({ key: `pipeline:${p.id}`, name: `Alur: ${p.name}` })),
    ...(maps.data?.themes ?? []).map((t) => ({ key: `theme:${t.id}`, name: `Peta Produk: ${t.name}` })),
  ];

  async function run(key: string, fn: () => Promise<string>) {
    setBusy(key);
    setMsg(null);
    try {
      toast.show(await fn());
    } catch (e) {
      setMsg({ tone: "red", text: errorText(e) });
    } finally {
      setBusy(null);
      live.reload();
    }
  }
  const test = (key: string) => run(key, async () => {
    const r = await mutate<{ ok: boolean; code: string | null }>("/api/v1/woowa/live/test", "POST", { flow_key: key, number: number.trim() });
    if (!r.ok) throw new MutationError("server", 0, r.code ?? "TEST_FAILED", `Uji internal gagal (${r.code}).`, {});
    return "Uji internal terkirim";
  });
  const toggle = (key: string, on: boolean) => run(key, async () => {
    await mutate("/api/v1/woowa/live", "PUT", { flow_key: key, on });
    return on ? "Kirim nyata dinyalakan" : "Kirim nyata dimatikan";
  });

  return (
    <Panel pad title="Kirim nyata per alur">
      {s.reason ? <Notice tone="amber">{`${s.reason} Semua alur tetap simulasi.`}</Notice> : null}
      <Notice>Pesan bertautan (bayar, lanjut checkout, penawaran) tetap diblokir di mode nyata sampai format tautan Scalev divalidasi.</Notice>
      {canWrite && s.available ? (
        <label className={styles.field} htmlFor={`${id}-t`}>
          Nomor untuk uji internal
          <input id={`${id}-t`} inputMode="tel" value={number} onChange={(e) => setNumber(e.target.value)} />
          <span className={styles.hint}>Harus sudah tercatat sebagai nomor uji internal.</span>
        </label>
      ) : null}
      {msg ? <Notice tone={msg.tone} live>{msg.text}</Notice> : null}
      <ul className={styles.list} aria-label="Saklar kirim nyata">
        {flows.map((f) => {
          const on = s.on.includes(f.key);
          return (
            <li key={f.key} className={styles.item}>
              <div className={styles.main}>
                <b>{f.name}</b>
                <small className={styles.muted}>{s.tested.includes(f.key) ? "Uji internal berhasil" : "Belum diuji"}</small>
              </div>
              <div className={styles.badges}>
                <RealSendBadge flow={f.key} live={s} />
                {canWrite && s.available && !on ? <Button size="small" disabled={busy !== null || !number.trim()} onClick={() => test(f.key)}>Uji internal</Button> : null}
                {canWrite && on ? <Button size="small" tone="danger" disabled={busy !== null} onClick={() => toggle(f.key, false)}>Matikan</Button> : null}
                {canWrite && !on && s.available && s.tested.includes(f.key) ? <Button size="small" disabled={busy !== null} onClick={() => setConfirm(f)}>Nyalakan</Button> : null}
              </div>
            </li>
          );
        })}
      </ul>
      <Dialog open={!!confirm} onClose={() => setConfirm(null)} title="Nyalakan kirim nyata">
        {confirm ? (
          <>
            <Notice tone="amber">{`${confirm.name}: pesan otomatis berikutnya dikirim ke nomor pelanggan asli. Izin, STOP, jam kirim dan batas frekuensi tetap berlaku.`}</Notice>
            <div className={styles.actions}>
              <Button onClick={() => setConfirm(null)}>Batal</Button>
              <Button variant="primary" onClick={() => { const key = confirm.key; setConfirm(null); void toggle(key, true); }}>Ya, nyalakan</Button>
            </div>
          </>
        ) : null}
      </Dialog>
    </Panel>
  );
}
