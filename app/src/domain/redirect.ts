export const DEFAULT_HOME = "/ringkasan";

/** Terima hanya rute internal ("/x"); tolak "//host", "/\\host" dan skema luar. */
export function safeNext(next: string | null | undefined): string {
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\") || /[\r\n]/.test(next)) {
    return DEFAULT_HOME;
  }
  if (next.startsWith("/masuk") || next.startsWith("/api/")) return DEFAULT_HOME;
  return next;
}
