"use client";

import { useRouter } from "next/navigation";
import { startTransition, useEffect, useRef, useState, type ReactNode } from "react";
import { HEADER_LATAR } from "@/domain/live";
import { ApiRequestError, apiFetch } from "@/features/api";
import { LiveClient, type EventSourceLike } from "./client";
import { LiveContext } from "./context";

/** Membuka aliran /api/v1/events sekali per shell dan membagikannya ke semua panel. */
export function LiveProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const routerRef = useRef(router);
  useEffect(() => {
    routerRef.current = router;
  });
  const [client, setClient] = useState<LiveClient | null>(null);

  useEffect(() => {
    if (typeof EventSource === "undefined") return;
    const c = new LiveClient({
      open: (url) => new EventSource(url, { withCredentials: true }) as unknown as EventSourceLike,
      poll: async () => {
        try {
          await apiFetch("/api/v1/overview", { headers: { [HEADER_LATAR]: "1" } });
        } catch (e) {
          if (e instanceof ApiRequestError && e.kind === "unauthenticated") {
            routerRef.current.replace(`/masuk?next=${encodeURIComponent(window.location.pathname + window.location.search)}`);
          }
          throw e;
        }
      },
      now: () => Date.now(),
      setTimeout: (fn, ms) => window.setTimeout(fn, ms),
      clearTimeout: (h) => window.clearTimeout(h as number),
      setInterval: (fn, ms) => window.setInterval(fn, ms),
      clearInterval: (h) => window.clearInterval(h as number),
      hidden: () => document.hidden,
      // Menyegarkan komponen server (kotak Integrasi) tanpa memuat ulang halaman; state klien dan scroll tetap.
      refreshShell: () => startTransition(() => routerRef.current.refresh()),
    });
    c.start();
    setClient(c);
    const onVisible = () => {
      if (!document.hidden) c.visible();
    };
    const onOnline = () => c.online();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onOnline);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onOnline);
      c.stop();
      setClient(null);
    };
  }, []);

  return <LiveContext.Provider value={client}>{children}</LiveContext.Provider>;
}
