import { Info } from "lucide-react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { BrandMark } from "@/components/shell/BrandMark";
import { safeNext } from "@/domain/redirect";
import { currentContext } from "@/server/auth";
import { getEnv } from "@/server/env";
import { LoginForm } from "./LoginForm";
import styles from "./login.module.css";

export const metadata: Metadata = { title: "Masuk" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string | string[] }> }) {
  const sp = await searchParams;
  const next = safeNext(Array.isArray(sp.next) ? sp.next[0] : sp.next);
  if (await currentContext()) redirect(next);
  const simulation = getEnv().mode !== "live";

  return (
    <div className={styles.page}>
      <main className={styles.panel}>
        <div className={styles.brand}>
          <BrandMark />
          NgajiGaes
        </div>
        <h1>Masuk ke NgajiGaes</h1>
        {simulation ? (
          <>
            <div className={styles.note}>
              <Info size={17} aria-hidden="true" style={{ marginTop: 2 }} />
              <span>Ini mode simulasi. Semua data contoh dan tidak ada pesan atau perubahan iklan yang dikirim ke akun asli.</span>
            </div>
            <LoginForm next={next} />
          </>
        ) : (
          <p>Login produksi belum tersedia pada versi ini. Hubungi pemilik sistem.</p>
        )}
      </main>
    </div>
  );
}
