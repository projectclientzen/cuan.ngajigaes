import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { Notice, ToastProvider } from "@/components/ui";
import Link from "next/link";
import { AppShell, type ShellSource } from "@/components/shell/AppShell";
import { safeNext } from "@/domain/redirect";
import { fmtTime } from "@/domain/format";
import { ctxCan, currentContext } from "@/server/auth";
import { getEnv } from "@/server/env";
import { buildMe, getShellSources } from "@/server/me";

const NAMES = { scalev: "Scalev", meta: "Meta Ads", woowa: "WooWa" } as const;

export default async function AppLayout({ children }: { children: ReactNode }) {
  // Render server juga dipicu event live (router.refresh), jadi tidak memperpanjang sesi (R-45); permintaan API yang melakukannya.
  const ctx = await currentContext({ touch: false });
  if (!ctx) {
    const next = safeNext((await headers()).get("x-next-path"));
    redirect(`/masuk?next=${encodeURIComponent(next)}`);
  }
  if (ctx.mustChangePassword) redirect("/masuk/sandi");
  if (ctx.mustVerifyMfa) redirect("/masuk/mfa");
  const [me, src] = await Promise.all([buildMe(ctx), getShellSources(ctx.storeId)]);
  const sources: ShellSource[] = (Object.keys(NAMES) as (keyof typeof NAMES)[]).map((k) => {
    const s = src[k];
    const warn = s.status === "stale" || s.status === "error";
    return { name: NAMES[k], warn, note: warn ? "Tertunda" : s.last_success_at ? fmtTime(s.last_success_at) : "—" };
  });
  return (
    <AppShell
      user={{ name: me.user.name, initials: me.user.initials, roleLabel: me.user.role_label }}
      simulation={me.simulation}
      pipelineCount={me.nav_counts?.pipeline}
      sources={sources}
      stores={me.stores}
      activeStoreId={ctx.storeId}
      mfaLink={getEnv().mode !== "demo"}
      alarms={ctxCan(ctx, "settings.read")}
    >
      {!me.simulation && !src.scalev.last_success_at ? (
        <div style={{ marginBottom: 16 }}>
          <Notice>
            Belum ada data. Hubungkan Scalev di <Link href="/pengaturan">Pengaturan &gt; Integrasi</Link>.
          </Notice>
        </div>
      ) : null}
      <ToastProvider>{children}</ToastProvider>
    </AppShell>
  );
}
