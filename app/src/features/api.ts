"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { HEADER_LATAR, type LiveKind } from "@/domain/live";
import { useLiveRevalidate } from "./live/context";

export type ApiErrorKind = "unauthenticated" | "forbidden" | "not_found" | "conflict" | "validation" | "network" | "server";

export class ApiRequestError extends Error {
  constructor(
    public kind: ApiErrorKind,
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

function kindOf(status: number): ApiErrorKind {
  if (status === 401) return "unauthenticated";
  if (status === 403) return "forbidden";
  if (status === 404) return "not_found";
  if (status === 409) return "conflict";
  if (status === 422) return "validation";
  return "server";
}

/** Ubah Response gagal menjadi ApiRequestError (membaca pesan dari { error: { code, message } }). */
export async function toRequestError(res: Response): Promise<ApiRequestError> {
  let code = "ERROR";
  let message = "Terjadi kesalahan. Coba lagi.";
  try {
    const body = (await res.json()) as { error?: { code?: string; message?: string } };
    if (body.error?.code) code = body.error.code;
    if (body.error?.message) message = body.error.message;
  } catch {
    /* body bukan JSON */
  }
  return new ApiRequestError(kindOf(res.status), res.status, code, message);
}

/** fetch ke /api/v1 dengan cookie sesi dan tanpa cache. */
export async function apiFetch<T>(url: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { credentials: "same-origin", cache: "no-store", ...init });
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") throw e;
    throw new ApiRequestError("network", 0, "NETWORK", "Tidak dapat terhubung ke server. Periksa koneksi Anda.");
  }
  if (!res.ok) throw await toRequestError(res);
  return (await res.json()) as T;
}

interface Slot<T> {
  url: string | null;
  data: T | null;
  error: ApiRequestError | null;
  tick: number;
}

export interface ApiState<T> {
  /** null selama memuat URL ini (tidak pernah menampilkan data URL lain). */
  data: T | null;
  error: ApiRequestError | null;
  loading: boolean;
  reload: () => void;
}

export interface ApiOptions {
  /**
   * Jenis perubahan (pembaruan langsung) yang memuat ulang data ini. Muat ulang berjalan diam-diam: data lama tetap tampil
   * sampai data baru tiba (tanpa kerangka pemuatan, fokus dan scroll tidak bergeser), dengan filter/URL yang sedang aktif.
   * Gagal saat muat ulang diam tidak menghapus data yang sudah tampil.
   */
  revalidateOn?: readonly LiveKind[] | "all";
}

/** GET JSON. 401 → /masuk?next=…; 403 → error.kind "forbidden". url null = tidak memuat. */
export function useApi<T>(url: string | null, opts: ApiOptions = {}): ApiState<T> {
  const router = useRouter();
  const [tick, setTick] = useState(0);
  const [liveTick, setLiveTick] = useState(0);
  const [slot, setSlot] = useState<Slot<T>>({ url: null, data: null, error: null, tick: 0 });
  const routerRef = useRef(router);
  const slotRef = useRef(slot);
  const silentRef = useRef(false);
  useEffect(() => {
    routerRef.current = router;
    slotRef.current = slot;
  });

  useLiveRevalidate(url === null ? undefined : opts.revalidateOn, () => {
    silentRef.current = true;
    setLiveTick((t) => t + 1);
  });

  useEffect(() => {
    if (url === null) return;
    const latar = silentRef.current && slotRef.current.url === url;
    const silent = latar && slotRef.current.data !== null;
    silentRef.current = false;
    const ctl = new AbortController();
    apiFetch<T>(url, { signal: ctl.signal, ...(latar ? { headers: { [HEADER_LATAR]: "1" } } : {}) })
      .then((data) =>
        setSlot((prev) =>
          // Data identik: pertahankan objek lama agar tidak ada render ulang.
          silent && prev.url === url && prev.tick === tick && JSON.stringify(prev.data) === JSON.stringify(data) ? prev : { url, data, error: null, tick },
        ),
      )
      .catch((e: unknown) => {
        if (e instanceof DOMException && e.name === "AbortError") return;
        const err = e instanceof ApiRequestError ? e : new ApiRequestError("network", 0, "NETWORK", "Terjadi kesalahan. Coba lagi.");
        if (err.kind === "unauthenticated") {
          routerRef.current.replace(`/masuk?next=${encodeURIComponent(window.location.pathname + window.location.search)}`);
          return;
        }
        if (silent && err.kind !== "forbidden") return; // pertahankan data yang sudah tampil; indikator status yang memberi tahu
        setSlot({ url, data: null, error: err, tick });
      });
    return () => ctl.abort();
  }, [url, tick, liveTick]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  const fresh = url !== null && slot.url === url && slot.tick === tick;
  return { data: fresh ? slot.data : null, error: fresh ? slot.error : null, loading: url !== null && !fresh, reload };
}

/** Kunci idempotensi per pembukaan dialog. */
export function newIdempotencyKey(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `k-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}
