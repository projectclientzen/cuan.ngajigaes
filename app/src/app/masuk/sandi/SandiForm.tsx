"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import styles from "../login.module.css";

interface Props {
  login: string;
  /** Masuk dengan sandi sementara: hanya bisa ganti sandi atau keluar. */
  forced: boolean;
  needCode: boolean;
  min: number;
}

export function SandiForm({ login, forced, needCode, min }: Props) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    const value = (k: string) => String(f.get(k) ?? "");
    setPending(true);
    setError(null);
    try {
      const res = await fetch("/api/v1/auth/password", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ current_password: value("current"), new_password: value("new"), confirm_password: value("confirm"), code: value("code").trim() || undefined }),
      });
      const j = (await res.json().catch(() => ({}))) as { mfa_enroll_required?: boolean; error?: { code?: string; message?: string } };
      if (res.ok) {
        if (j.mfa_enroll_required) {
          router.replace("/masuk/mfa");
          router.refresh();
          return;
        }
        if (forced) {
          router.replace("/ringkasan");
          router.refresh();
          return;
        }
        form.reset();
        setDone(true);
        return;
      }
      setDone(false);
      // Sesi berakhir (mis. sandi sementara lewat 24 jam atau sandi baru diterbitkan).
      if (j.error?.code === "UNAUTHENTICATED") return router.replace("/masuk");
      setError(j.error?.message ?? "Sandi belum diganti. Coba lagi.");
    } catch {
      setError("Tidak bisa terhubung ke server. Coba lagi.");
    } finally {
      setPending(false);
    }
  }

  async function logout() {
    await fetch("/api/v1/session", { method: "DELETE" });
    window.sessionStorage.clear();
    router.replace("/masuk");
    router.refresh();
  }

  return (
    <>
      <p>
        {forced
          ? "Anda masuk dengan sandi sementara. Buat sandi sendiri untuk melanjutkan. Sandi sementara ini tidak bisa dipakai masuk lagi."
          : "Sesudah diganti, sesi Anda di perangkat lain dikeluarkan."}
      </p>
      <form className={styles.form} method="post" onSubmit={submit} noValidate>
        <input type="text" name="username" autoComplete="username" value={login} readOnly hidden />
        <div className={styles.field}>
          <label htmlFor="current">{forced ? "Sandi sementara" : "Sandi lama"}</label>
          <input id="current" name="current" type="password" className={styles.input} autoComplete="current-password" required readOnly={pending} />
        </div>
        <div className={styles.field}>
          <label htmlFor="new">Sandi baru</label>
          <input id="new" name="new" type="password" className={styles.input} autoComplete="new-password" minLength={min} maxLength={200} required readOnly={pending} aria-describedby="new-hint" />
          <small id="new-hint">Minimal {min} karakter.</small>
        </div>
        <div className={styles.field}>
          <label htmlFor="confirm">Ulangi sandi baru</label>
          <input id="confirm" name="confirm" type="password" className={styles.input} autoComplete="new-password" required readOnly={pending} />
        </div>
        {needCode && (
          <div className={styles.field}>
            <label htmlFor="code">Kode verifikasi</label>
            <input id="code" name="code" type="text" className={`${styles.input} ${styles.mono}`} autoComplete="one-time-code" autoCapitalize="none" spellCheck={false} required readOnly={pending} aria-describedby="code-hint" />
            <small id="code-hint">Kode 6 digit dari autentikator atau kode cadangan. Kode yang dipakai untuk masuk tidak berlaku lagi, tunggu kode berikutnya.</small>
          </div>
        )}
        <button type="submit" className={styles.primary} disabled={pending}>
          {pending ? "Menyimpan..." : "Simpan sandi baru"}
        </button>
      </form>
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
      {done && !error && (
        <p className={styles.ok} role="status">
          Sandi diganti.
        </p>
      )}
      {forced ? (
        <button type="button" className={styles.secondary} style={{ marginTop: 16 }} onClick={logout}>
          Keluar
        </button>
      ) : (
        <Link href="/ringkasan" className={styles.link}>
          Kembali ke dashboard
        </Link>
      )}
    </>
  );
}
