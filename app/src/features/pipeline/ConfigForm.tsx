"use client";

import { Plus, Trash2 } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui";
import { FIELD_ENUM, FIELD_OPS, MANUAL_STAGES } from "@/domain/pipeline/config";
import { BINDING_LABEL, MESSAGE_PURPOSES, PURPOSE_LABEL, VARIABLE_BINDINGS } from "@/domain/pipeline/messages";
import { FACT_FIELDS, FACT_LABEL, OP_LABEL, TRIGGER_EVENTS, TRIGGER_LABEL, type FactField, type Op, type StepDef } from "@/domain/pipeline/types";
import type { CrmOptions } from "@/types/crm";
import { stageLabel } from "@/features/crm/labels";
import styles from "./props.module.css";

type Cfg = Record<string, unknown>;
interface Rule { field: FactField; op: Op; value?: unknown }

const ENUM_LABEL: Record<string, string> = { paid: "Lunas", unpaid: "Belum lunas", closed: "Gagal/kedaluwarsa", granted: "Aktif", revoked: "Dicabut", none: "Belum ada", active: "Aktif", abandoned: "Terhenti", completed: "Selesai", expired: "Kedaluwarsa" };

function F({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className={styles.field}>
      <span>{label}</span>
      {children}
      {hint ? <small>{hint}</small> : null}
    </label>
  );
}

export function ConfigForm({ step, options, disabled, onChange }: { step: StepDef; options: CrmOptions; disabled: boolean; onChange: (c: Cfg) => void }) {
  const c = step.config as Cfg;
  const set = (patch: Cfg) => onChange({ ...c, ...patch });
  const products = options.products;
  const productSelect = (value: unknown, on: (v: string) => void, label: string) => (
    <F label={label}>
      <select disabled={disabled} value={String(value ?? "")} onChange={(e) => on(e.target.value)}>
        <option value="">Pilih produk</option>
        {products.map((p) => (
          <option key={p.id} value={p.id}>{p.name}</option>
        ))}
      </select>
    </F>
  );

  switch (step.kind) {
    case "trigger": {
      const ids = (c.product_ids as string[] | undefined) ?? [];
      return (
        <>
          <F label="Kejadian pemicu">
            <select disabled={disabled} value={String(c.event ?? "")} onChange={(e) => set({ event: e.target.value })}>
              {TRIGGER_EVENTS.map((t) => (
                <option key={t} value={t}>{TRIGGER_LABEL[t]}</option>
              ))}
            </select>
          </F>
          <fieldset className={styles.fieldset} disabled={disabled}>
            <legend>Hanya untuk produk (opsional)</legend>
            {products.map((p) => (
              <label key={p.id} className={styles.check}>
                <input type="checkbox" checked={ids.includes(p.id)} onChange={(e) => set({ product_ids: e.target.checked ? [...ids, p.id] : ids.filter((x) => x !== p.id) })} />
                {p.name}
              </label>
            ))}
            <small>Kosong berarti semua produk.</small>
          </fieldset>
        </>
      );
    }

    case "condition": {
      const rules = (c.rules as Rule[] | undefined) ?? [];
      const recheck = c.recheck as { minutes: number; max: number } | undefined;
      const upd = (i: number, r: Rule) => set({ rules: rules.map((x, j) => (j === i ? r : x)) });
      return (
        <>
          <F label="Gabungkan aturan dengan">
            <select disabled={disabled} value={String(c.match ?? "all")} onChange={(e) => set({ match: e.target.value })}>
              <option value="all">DAN (semua terpenuhi)</option>
              <option value="any">ATAU (salah satu)</option>
            </select>
          </F>
          {rules.map((r, i) => {
            const ops = FIELD_OPS[r.field];
            const en = FIELD_ENUM[r.field];
            const bool = r.op === "is_true" || r.op === "is_false";
            return (
              <div key={i} className={styles.rule}>
                <F label={`Aturan ${i + 1}`}>
                  <select
                    disabled={disabled}
                    value={r.field}
                    onChange={(e) => {
                      const f = e.target.value as FactField;
                      const o = FIELD_OPS[f][0]!;
                      upd(i, { field: f, op: o, value: FIELD_ENUM[f]?.[0] ?? (f === "order.amount" || f === "time.hour_wib" ? 0 : "") });
                    }}
                  >
                    {FACT_FIELDS.map((f) => (
                      <option key={f} value={f}>{FACT_LABEL[f]}</option>
                    ))}
                  </select>
                </F>
                <select disabled={disabled} aria-label={`Operator aturan ${i + 1}`} value={r.op} onChange={(e) => upd(i, { ...r, op: e.target.value as Op })}>
                  {ops.map((o) => (
                    <option key={o} value={o}>{OP_LABEL[o]}</option>
                  ))}
                </select>
                {r.field === "contact.owns_product" ? (
                  <select disabled={disabled} aria-label={`Produk aturan ${i + 1}`} value={String(r.value ?? "")} onChange={(e) => upd(i, { ...r, value: e.target.value })}>
                    <option value="">Pilih produk</option>
                    {products.map((p) => (
                      <option key={p.id} value={p.id}>{p.name}</option>
                    ))}
                  </select>
                ) : r.field === "contact.has_tag" ? (
                  <input disabled={disabled} aria-label={`Tag aturan ${i + 1}`} value={String(r.value ?? "")} onChange={(e) => upd(i, { ...r, value: e.target.value.toLowerCase() })} placeholder="nama-tag" />
                ) : r.field === "order.amount" || r.field === "time.hour_wib" ? (
                  <input disabled={disabled} aria-label={`Nilai aturan ${i + 1}`} type="number" min={0} value={Number(r.value ?? 0)} onChange={(e) => upd(i, { ...r, value: Number(e.target.value) })} />
                ) : en && !bool ? (
                  r.op === "in" ? (
                    <input disabled={disabled} aria-label={`Nilai aturan ${i + 1}`} value={Array.isArray(r.value) ? r.value.join(",") : String(r.value ?? "")} onChange={(e) => upd(i, { ...r, value: e.target.value.split(",").map((x) => x.trim()).filter(Boolean) })} placeholder={en.join(",")} />
                  ) : (
                    <select disabled={disabled} aria-label={`Nilai aturan ${i + 1}`} value={String(r.value ?? en[0])} onChange={(e) => upd(i, { ...r, value: e.target.value })}>
                      {en.map((v) => (
                        <option key={v} value={v}>{r.field === "deal.stage" ? stageLabel(v) : (ENUM_LABEL[v] ?? v)}</option>
                      ))}
                    </select>
                  )
                ) : null}
                {rules.length > 1 && !disabled ? (
                  <Button size="small" icon={<Trash2 size={14} aria-hidden="true" />} onClick={() => set({ rules: rules.filter((_, j) => j !== i) })}>
                    Hapus aturan {i + 1}
                  </Button>
                ) : null}
              </div>
            );
          })}
          {!disabled && rules.length < 8 ? (
            <Button size="small" icon={<Plus size={14} aria-hidden="true" />} onClick={() => set({ rules: [...rules, { field: "order.payment_status", op: "eq", value: "unpaid" }] })}>
              Tambah aturan
            </Button>
          ) : null}
          <fieldset className={styles.fieldset} disabled={disabled}>
            <legend>Jika data belum pasti</legend>
            <label className={styles.check}>
              <input type="checkbox" checked={!!recheck} onChange={(e) => set({ recheck: e.target.checked ? { minutes: 15, max: 3 } : undefined })} />
              Periksa ulang dulu (terbatas)
            </label>
            {recheck ? (
              <div className={styles.two}>
                <F label="Tiap (menit)">
                  <input type="number" min={1} max={1440} value={recheck.minutes} onChange={(e) => set({ recheck: { ...recheck, minutes: Number(e.target.value) } })} />
                </F>
                <F label="Maks. percobaan">
                  <input type="number" min={1} max={5} value={recheck.max} onChange={(e) => set({ recheck: { ...recheck, max: Number(e.target.value) } })} />
                </F>
              </div>
            ) : null}
            <small>Setelah habis, alur mengikuti port “Tidak pasti” (wajib tersambung).</small>
          </fieldset>
        </>
      );
    }

    case "wait": {
      const mode = String(c.mode ?? "duration");
      const timeout = (c.timeout as { amount: number; unit: string } | undefined) ?? { amount: 1, unit: "day" };
      const unitSel = (value: string, on: (v: string) => void, label: string) => (
        <F label={label}>
          <select disabled={disabled} value={value} onChange={(e) => on(e.target.value)}>
            <option value="minute">menit</option>
            <option value="hour">jam</option>
            <option value="day">hari</option>
          </select>
        </F>
      );
      return (
        <>
          <F label="Jenis jeda">
            <select
              disabled={disabled}
              value={mode}
              onChange={(e) => {
                const m = e.target.value;
                onChange(m === "duration" ? { mode: "duration", amount: 60, unit: "minute", reference: "enter" } : m === "clock" ? { mode: "clock", at: "09:00" } : m === "datetime" ? { mode: "datetime", at: "", late_minutes: 60 } : { mode: "event", event: "order.paid", timeout: { amount: 1, unit: "day" } });
              }}
            >
              <option value="duration">Durasi</option>
              <option value="clock">Jam tertentu (WIB)</option>
              <option value="datetime">Tanggal dan jam (WIB)</option>
              <option value="event">Tunggu kejadian</option>
            </select>
          </F>
          {mode === "duration" ? (
            <>
              <div className={styles.two}>
                <F label="Nilai">
                  <input disabled={disabled} type="number" min={1} value={Number(c.amount ?? 60)} onChange={(e) => set({ amount: Number(e.target.value) })} />
                </F>
                {unitSel(String(c.unit ?? "minute"), (v) => set({ unit: v }), "Satuan")}
              </div>
              <F label="Mulai dari" hint="Jika lunas sebelum jeda selesai, jeda berakhir lebih awal (pemeriksaan wajib).">
                <select disabled={disabled} value={String(c.reference ?? "enter")} onChange={(e) => set({ reference: e.target.value })}>
                  <option value="enter">Saat masuk blok ini</option>
                  <option value="order_created">Order dibuat</option>
                  <option value="intent_activity">Aktivitas terakhir checkout</option>
                </select>
              </F>
            </>
          ) : null}
          {mode === "clock" ? (
            <F label="Jam (WIB)">
              <input disabled={disabled} type="time" value={String(c.at ?? "09:00")} onChange={(e) => set({ at: e.target.value })} />
            </F>
          ) : null}
          {mode === "datetime" ? (
            <>
              <F label="Tanggal dan jam (WIB)" hint="Untuk jadwal webinar. Jika waktunya sudah lewat, alur langsung lanjut.">
                <input disabled={disabled} type="datetime-local" value={String(c.at ?? "")} onChange={(e) => set({ at: e.target.value.slice(0, 16) })} />
              </F>
              <F label="Batas terlambat (menit)" hint="Untuk pengingat: pesan setelah jeda ini dilewati bila jadwal sudah lewat, atau tertunda lebih dari batas ini. Kosongkan untuk pesan sesudah acara, mis. rekaman.">
                <input disabled={disabled} type="number" min={1} max={10080} value={c.late_minutes === undefined ? "" : String(c.late_minutes)} onChange={(e) => set({ late_minutes: e.target.value === "" ? undefined : Math.trunc(Number(e.target.value)) })} />
              </F>
            </>
          ) : null}
          {mode === "event" ? (
            <>
              <F label="Kejadian">
                <select disabled={disabled} value="order.paid">
                  <option value="order.paid">Pembayaran sah</option>
                </select>
              </F>
              <div className={styles.two}>
                <F label="Tenggat">
                  <input disabled={disabled} type="number" min={1} value={timeout.amount} onChange={(e) => set({ timeout: { ...timeout, amount: Number(e.target.value) } })} />
                </F>
                {unitSel(timeout.unit, (v) => set({ timeout: { ...timeout, unit: v } }), "Satuan tenggat")}
              </div>
            </>
          ) : null}
          <small className={styles.note}>Maksimal 30 hari. Tidak ada timer tanpa batas.</small>
        </>
      );
    }

    case "message": {
      const purpose = String(c.purpose ?? "payment_reminder");
      const tpl = c.template as { key?: string; version?: number } | undefined;
      const choices = options.message_templates.filter((t) => t.purpose === purpose);
      const cur = options.message_templates.find((t) => t.key === tpl?.key && t.version === tpl?.version);
      const vars = (c.variables as Record<string, string> | undefined) ?? {};
      const defaults = (t: (typeof choices)[number]) => Object.fromEntries(Object.entries(t.variables).map(([k, v]) => [k, v[0]!]));
      return (
        <>
          <F label="Tujuan pesan">
            <select
              disabled={disabled}
              value={purpose}
              onChange={(e) => {
                const p = e.target.value;
                const t = options.message_templates.find((x) => x.purpose === p);
                onChange({ ...c, purpose: p, ...(t ? { template: { key: t.key, version: t.version }, variables: defaults(t) } : { template: undefined, variables: {} }), offer_product_id: p === "upsell" || p === "cross_sell" ? c.offer_product_id : undefined });
              }}
            >
              {MESSAGE_PURPOSES.map((p) => (
                <option key={p} value={p}>{PURPOSE_LABEL[p]}</option>
              ))}
            </select>
          </F>
          <F label="Template (versi tertentu)">
            <select
              disabled={disabled}
              value={tpl?.key ? `${tpl.key}@${tpl.version}` : ""}
              onChange={(e) => {
                const [k, v] = e.target.value.split("@");
                const t = options.message_templates.find((x) => x.key === k && x.version === Number(v));
                set(t ? { template: { key: t.key, version: t.version }, variables: defaults(t) } : { template: undefined, variables: {} });
              }}
            >
              <option value="">Pilih template</option>
              {choices.map((t) => (
                <option key={`${t.key}@${t.version}`} value={`${t.key}@${t.version}`}>{t.title} v{t.version}</option>
              ))}
            </select>
          </F>
          {cur ? <p className={styles.preview}>{cur.body}</p> : null}
          {cur
            ? Object.entries(cur.variables).map(([name, allowed]) => (
                <F key={name} label={`Variabel {${name}}`}>
                  <select disabled={disabled} value={vars[name] ?? ""} onChange={(e) => set({ variables: { ...vars, [name]: e.target.value } })}>
                    <option value="">Pilih sumber</option>
                    {VARIABLE_BINDINGS.filter((b) => allowed.includes(b)).map((b) => (
                      <option key={b} value={b}>{BINDING_LABEL[b]}</option>
                    ))}
                  </select>
                </F>
              ))
            : null}
          {purpose === "upsell" || purpose === "cross_sell" ? productSelect(c.offer_product_id, (v) => set({ offer_product_id: v || undefined }), "Produk penawaran") : null}
          <small className={styles.note}>Pengirim: WooWa (simulasi). Izin, STOP dan status bayar diperiksa ulang tepat sebelum pesan; tidak dapat dimatikan.</small>
        </>
      );
    }

    case "task":
      return (
        <>
          <F label="Judul tugas">
            <input disabled={disabled} maxLength={160} value={String(c.title ?? "")} onChange={(e) => set({ title: e.target.value })} />
          </F>
          <F label="Jenis">
            <select disabled={disabled} value={String(c.kind ?? "follow_up")} onChange={(e) => set({ kind: e.target.value })}>
              <option value="follow_up">Tindak lanjut</option>
              <option value="payment_check">Cek pembayaran</option>
              <option value="consent_check">Cek izin</option>
              <option value="other">Lainnya</option>
            </select>
          </F>
          <F label="PIC">
            <select disabled={disabled} value={String(c.assignee_id ?? "deal_owner")} onChange={(e) => set({ assignee_id: e.target.value })}>
              <option value="deal_owner">PIC peluang</option>
              {options.users.map((u) => (
                <option key={u.id} value={u.id}>{u.name}</option>
              ))}
            </select>
          </F>
          <F label="Batas waktu (menit sejak tugas dibuat)">
            <input disabled={disabled} type="number" min={1} max={43200} value={Number(c.due_minutes ?? 60)} onChange={(e) => set({ due_minutes: Number(e.target.value) })} />
          </F>
        </>
      );

    case "tag":
      return (
        <>
          <F label="Tag" hint="Huruf kecil, angka, - atau _">
            <input disabled={disabled} maxLength={40} value={String(c.tag ?? "")} onChange={(e) => set({ tag: e.target.value.toLowerCase() })} />
          </F>
          <F label="Tindakan">
            <select disabled={disabled} value={String(c.op ?? "add")} onChange={(e) => set({ op: e.target.value })}>
              <option value="add">Tambah tag</option>
              <option value="remove">Hapus tag</option>
            </select>
          </F>
        </>
      );

    case "stage":
      return (
        <>
          <F label="Tahap tujuan" hint="Tahap lunas/menang hanya berubah lewat bukti pembayaran.">
            <select disabled={disabled} value={String(c.stage ?? "")} onChange={(e) => set({ stage: e.target.value })}>
              {MANUAL_STAGES.map((s) => (
                <option key={s} value={s}>{stageLabel(s)}</option>
              ))}
            </select>
          </F>
          <F label="Alasan (opsional)">
            <input disabled={disabled} maxLength={200} value={String(c.reason ?? "")} onChange={(e) => set({ reason: e.target.value })} />
          </F>
          {c.stage === "hilang" ? (
            <F label="Alasan ditutup">
              <input disabled={disabled} maxLength={200} value={String(c.loss_reason ?? "")} onChange={(e) => set({ loss_reason: e.target.value })} />
            </F>
          ) : null}
        </>
      );

    case "offer":
      return (
        <>
          <F label="Jenis penawaran">
            <select disabled={disabled} value={String(c.kind ?? "upsell")} onChange={(e) => set({ kind: e.target.value })}>
              <option value="upsell">Upsell</option>
              <option value="cross_sell">Cross-sell</option>
            </select>
          </F>
          {productSelect(c.source_product_id, (v) => set({ source_product_id: v }), "Produk asal")}
          {productSelect(c.target_product_id, (v) => set({ target_product_id: v }), "Produk tujuan")}
          <F label="Prioritas (1 tertinggi)">
            <input disabled={disabled} type="number" min={1} max={1000} value={Number(c.priority ?? 100)} onChange={(e) => set({ priority: Number(e.target.value) })} />
          </F>
          <small className={styles.note}>Dilewati otomatis bila produk tujuan sudah dimiliki, termasuk lewat bundel.</small>
        </>
      );

    case "end":
      return (
        <F label="Hasil akhir">
          <select disabled={disabled} value={String(c.outcome ?? "done")} onChange={(e) => set({ outcome: e.target.value })}>
            <option value="done">Selesai</option>
            <option value="cancelled">Dibatalkan</option>
            <option value="needs_cs">Perlu penanganan CS</option>
          </select>
        </F>
      );
  }
}
