"use client";

import { ApiRequestError, type ApiErrorKind } from "@/features/api";

export interface ErrorInfo {
  current_revision?: number;
  issues?: { code: string; level: string; step_key: string | null; port: string | null; message: string }[];
}

/** Galat mutasi: membawa detail tubuh galat (issues dari 422, current_revision dari 409). */
export class MutationError extends ApiRequestError {
  constructor(kind: ApiErrorKind, status: number, code: string, message: string, public info: ErrorInfo) {
    super(kind, status, code, message);
  }
}

const kindOf = (s: number): ApiErrorKind => (s === 401 ? "unauthenticated" : s === 403 ? "forbidden" : s === 404 ? "not_found" : s === 409 ? "conflict" : s === 422 ? "validation" : "server");

/** Kirim mutasi JSON sekali saja (tanpa percobaan ulang otomatis; PRD: periksa hasil sebelum mengulang). */
export async function mutate<T>(url: string, method: "POST" | "PUT" | "PATCH" | "DELETE", body: unknown, headers: Record<string, string> = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { method, headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body ?? {}), credentials: "same-origin", cache: "no-store" });
  } catch {
    throw new MutationError("network", 0, "NETWORK", "Tidak dapat terhubung ke server. Periksa koneksi lalu cek hasil sebelum mengulang.", {});
  }
  if (!res.ok) {
    let err: { code?: string; message?: string } & ErrorInfo = {};
    try {
      err = ((await res.json()) as { error?: typeof err }).error ?? {};
    } catch {
      /* bukan JSON */
    }
    throw new MutationError(kindOf(res.status), res.status, err.code ?? "ERROR", err.message ?? "Terjadi kesalahan. Coba lagi.", err);
  }
  return (await res.json()) as T;
}
