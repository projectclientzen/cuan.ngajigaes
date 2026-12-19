// Format berkas sampel Fase 0 (dipakai penyamar dan pencocok).
//
// Berkas sampel = pembungkus { _meta, body } atau isi mentah (body saja). Jenis dikenali otomatis bila _meta.jenis kosong.
// Kode di folder ini TIDAK PERNAH memanggil jaringan. Ada tes yang menjaganya (tests/unit/fase0.test.ts).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

export type Sumber = "scalev" | "woowa";
export type Jenis = "webhook" | "api_order" | "api_list" | "kirim" | "status";

export interface Meta {
  sumber?: string;
  jenis?: string;
  sintetis?: boolean;
  dimasamarkan?: boolean;
  catatan?: string;
  http_status?: number;
  headers?: Record<string, string>;
  [k: string]: unknown;
}

export interface Sampel {
  /** Jalur relatif terhadap folder masukan (untuk laporan). */
  berkas: string;
  meta: Meta;
  body: unknown;
}

export type Obj = Record<string, unknown>;
export const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

export class InputError extends Error {}

/** Daftar berkas .json (rekursif, urut abjad). Menerima satu berkas atau folder. */
export function daftarBerkas(masuk: string): { akar: string; berkas: string[] } {
  const abs = resolve(masuk);
  let st;
  try {
    st = statSync(abs);
  } catch {
    throw new InputError(`Jalur masukan tidak ditemukan: ${masuk}`);
  }
  if (st.isFile()) return { akar: resolve(abs, ".."), berkas: [abs] };
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.name.startsWith(".") || e.name === "node_modules") continue;
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile() && e.name.endsWith(".json") && e.name !== "pemetaan.json") out.push(p);
    }
  };
  walk(abs);
  return { akar: abs, berkas: out };
}

export function bacaSampel(akar: string, berkas: string): Sampel {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(berkas, "utf8"));
  } catch {
    throw new InputError(`Bukan JSON valid: ${relative(akar, berkas) || berkas}`);
  }
  const nama = relative(akar, berkas) || berkas;
  if (isObj(raw) && "body" in raw && isObj(raw._meta)) return { berkas: nama, meta: raw._meta as Meta, body: raw.body };
  return { berkas: nama, meta: {}, body: raw };
}

/** Tebak jenis dari bentuk isi bila _meta.jenis kosong. */
export function tebakJenis(sumber: Sumber, body: unknown): Jenis | null {
  if (!isObj(body)) return null;
  if (sumber === "scalev") {
    if ("event" in body && "unique_id" in body) return "webhook";
    if (Array.isArray(body.data)) return "api_list";
    if ("order_id" in body || (isObj(body.data) && "order_id" in body.data)) return "api_order";
    return null;
  }
  if ("event_key" in body || "eventKey" in body || "event_id" in body || ("event" in body && "data" in body)) return "webhook";
  if ("state" in body || "found" in body) return "status";
  if ("provider_ref" in body || "providerRef" in body || "message_id" in body || "status" in body || "success" in body) return "kirim";
  return null;
}

export function jenisSampel(sumber: Sumber, s: Sampel): Jenis | null {
  const j = s.meta.jenis;
  if (j === "webhook" || j === "api_order" || j === "api_list" || j === "kirim" || j === "status") return j;
  return tebakJenis(sumber, s.body);
}
