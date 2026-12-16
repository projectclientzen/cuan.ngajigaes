// Titik masuk modul live: singleton per proses (bertahan melewati HMR), pemilihan sumber menurut mode, dan penerbitan perubahan fixture.
import { simStoreFor } from "@/demo/users";
import type { LiveKind } from "@/domain/live";
import { appendOutbox } from "@/server/db/outbox";
import { getPool } from "@/server/db/pool";
import { withTx } from "@/server/db/tx";
import { getEnv } from "@/server/env";
import { DemoSource } from "./demo-source";
import { PgSource } from "./pg-source";
import type { LiveSource } from "./source";
import { LiveRegistry } from "./stream";

interface Holder {
  demo?: DemoSource;
  pg?: PgSource;
  registry?: LiveRegistry;
}
const g = globalThis as { __ngLive?: Holder };
const holder = (): Holder => (g.__ngLive ??= {});

export function demoSource(): DemoSource {
  const h = holder();
  return (h.demo ??= new DemoSource());
}

export function pgSource(): PgSource {
  const h = holder();
  return (h.pg ??= new PgSource());
}

export function liveRegistry(): LiveRegistry {
  const h = holder();
  return (h.registry ??= new LiveRegistry());
}

/** Mode demo memakai sumber memori (tanpa PostgreSQL); test dan live memakai change_outbox. */
export function liveSource(): LiveSource {
  return getEnv().mode === "demo" ? demoSource() : pgSource();
}

/**
 * Tandai perubahan pada state fixture (target, keputusan, Meta tertunda) yang belum disimpan di tabel bisnis.
 * Demo: revisi memori. Test: baris change_outbox sungguhan agar revisi tunggal dan konsisten dengan sumber lain.
 * Live: tidak dipakai (state demo dilarang di live); data bisnis menulis outbox lewat transaksinya sendiri.
 */
export function publishFixtureChange(kind: LiveKind): void {
  const env = getEnv();
  if (env.mode === "demo") {
    demoSource().publish(simStoreFor("demo").id, kind);
  } else if (env.mode === "test") {
    const code = simStoreFor("test").id;
    void (async () => {
      const store = await pgSource().resolveStore(code);
      if (store) await withTx((tx) => appendOutbox(tx, store, kind, null), getPool());
    })().catch((e) => console.error("[live] gagal menerbitkan perubahan fixture:", e instanceof Error ? e.message : "error"));
  }
}
