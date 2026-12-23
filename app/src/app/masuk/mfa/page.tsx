import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Wordmark } from "@/components/shell/Wordmark";
import { currentContext } from "@/server/auth";
import { mfaStatus } from "@/server/auth-mfa";
import { getPool } from "@/server/db/pool";
import { getEnv } from "@/server/env";
import styles from "../login.module.css";
import { MfaPanel } from "./MfaPanel";

export const metadata: Metadata = { title: "Verifikasi dua langkah" };

export default async function MfaPage() {
  const ctx = await currentContext();
  if (!ctx) redirect("/masuk");
  const demo = getEnv().mode === "demo";
  const st = demo ? null : await mfaStatus(getPool(), ctx.user.id);

  return (
    <div className={styles.page}>
      <main className={styles.panel}>
        <div className={styles.brand}>
          <Wordmark height={32} />
        </div>
        <h1>Verifikasi dua langkah</h1>
        {demo || !st ? (
          <p>Mode simulasi tidak memakai verifikasi dua langkah (tidak ada akun nyata). Fitur ini aktif pada mode uji dan produksi.</p>
        ) : (
          <MfaPanel enrolled={st.enrolled} verifiedAt={ctx.mfaVerifiedAt?.toISOString() ?? null} recoveryLeft={st.recoveryLeft} wajib={ctx.mustVerifyMfa === true} />
        )}
      </main>
    </div>
  );
}
