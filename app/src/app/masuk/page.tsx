import { Info } from "lucide-react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Wordmark } from "@/components/shell/Wordmark";
import { safeNext } from "@/domain/redirect";
import { currentContext } from "@/server/auth";
import { getEnv } from "@/server/env";
import { LoginForm } from "./LoginForm";
import { PasswordLoginForm } from "./PasswordLoginForm";
import styles from "./login.module.css";

export const metadata: Metadata = { title: "Masuk" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string | string[] }> }) {
  const sp = await searchParams;
  const next = safeNext(Array.isArray(sp.next) ? sp.next[0] : sp.next);
  if (await currentContext()) redirect(next);
  const mode = getEnv().mode;

  return (
    <div className={styles.page}>
      <main className={styles.panel}>
        <div className={styles.brand}>
          <Wordmark height={32} />
        </div>
        <h1>Masuk ke NgajiGaes</h1>
        {mode === "demo" ? (
          <>
            <div className={styles.note}>
              <Info size={17} aria-hidden="true" style={{ marginTop: 2 }} />
              <span>Ini mode simulasi. Semua data contoh dan tidak ada pesan atau perubahan iklan yang dikirim ke akun asli.</span>
            </div>
            <LoginForm next={next} />
          </>
        ) : (
          <>
            {mode === "test" && (
              <div className={styles.note}>
                <Info size={17} aria-hidden="true" style={{ marginTop: 2 }} />
                <span>Mode uji dengan basis data sintetis. Tidak ada pesan atau perubahan iklan yang dikirim ke akun asli.</span>
              </div>
            )}
            <PasswordLoginForm next={next} />
          </>
        )}
      </main>
    </div>
  );
}
