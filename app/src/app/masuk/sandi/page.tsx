import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Wordmark } from "@/components/shell/Wordmark";
import { currentContext } from "@/server/auth";
import { mfaStatus } from "@/server/auth-mfa";
import { SANDI_MIN } from "@/server/db/password";
import { getPool } from "@/server/db/pool";
import { getEnv } from "@/server/env";
import styles from "../login.module.css";
import { SandiForm } from "./SandiForm";

export const metadata: Metadata = { title: "Ganti sandi" };

export default async function SandiPage() {
  const ctx = await currentContext();
  if (!ctx) redirect("/masuk");
  if (!ctx.mustChangePassword && ctx.mustVerifyMfa) redirect("/masuk/mfa");
  const demo = getEnv().mode === "demo";
  const mfa = demo ? null : await mfaStatus(getPool(), ctx.user.id);

  return (
    <div className={styles.page}>
      <main className={styles.panel}>
        <div className={styles.brand}>
          <Wordmark height={32} />
        </div>
        <h1>Ganti sandi</h1>
        {!mfa ? (
          <p>Mode simulasi tidak memakai sandi (tidak ada akun nyata). Fitur ini aktif pada mode uji dan produksi.</p>
        ) : (
          <SandiForm login={ctx.user.login} forced={ctx.mustChangePassword === true} needCode={mfa.enrolled} min={SANDI_MIN} />
        )}
      </main>
    </div>
  );
}
