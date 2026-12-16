// Registri handler pekerjaan. Dipisah dari index.ts agar modul handler (mis. scalev.ts) dapat mendaftar
// tanpa impor melingkar. API publik tetap `registerHandler` yang juga diekspor dari ./index.
import type { JobRow } from "../src/server/db/jobs";

export type JobHandler = (job: JobRow) => Promise<void>;

const handlers = new Map<string, JobHandler>();

export function registerHandler(queue: string, kind: string, h: JobHandler): void {
  handlers.set(`${queue}:${kind}`, h);
}

export function getHandler(queue: string, kind: string): JobHandler | undefined {
  return handlers.get(`${queue}:${kind}`);
}

export const QUEUES = ["inbox", "outbox", "reconcile"] as const;
