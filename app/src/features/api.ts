"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";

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

/** GET JSON. 401 → /masuk?next=…; 403 → error.kind "forbidden". url null = tidak memuat. */
export function useApi<T>(url: string | null): ApiState<T> {
  const router = useRouter();
  const [tick, setTick] = useState(0);
  const [slot, setSlot] = useState<Slot<T>>({ url: null, data: null, error: null, tick: 0 });
  const routerRef = useRef(router);
  useEffect(() => {
    routerRef.current = router;
  });

  useEffect(() => {
    if (url === null) return;
    const ctl = new AbortController();
    apiFetch<T>(url, { signal: ctl.signal })
      .then((data) => setSlot({ url, data, error: null, tick }))
      .catch((e: unknown) => {
        if (e instanceof DOMException && e.name === "AbortError") return;
        const err = e instanceof ApiRequestError ? e : new ApiRequestError("network", 0, "NETWORK", "Terjadi kesalahan. Coba lagi.");
        if (err.kind === "unauthenticated") {
          routerRef.current.replace(`/masuk?next=${encodeURIComponent(window.location.pathname + window.location.search)}`);
          return;
        }
        setSlot({ url, data: null, error: err, tick });
      });
    return () => ctl.abort();
  }, [url, tick]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  const fresh = url !== null && slot.url === url && slot.tick === tick;
  return { data: fresh ? slot.data : null, error: fresh ? slot.error : null, loading: url !== null && !fresh, reload };
}

/** Kunci idempotensi per pembukaan dialog. */
export function newIdempotencyKey(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `k-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}
