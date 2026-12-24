"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import styles from "./login.module.css";

type Fail = { code?: string; message?: string };

/** Login sandi untuk mode test/live. Pesan gagal selalu generik; kolom kode muncul hanya bila server memintanya. */
export function PasswordLoginForm({ next }: { next: string }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [needCode, setNeedCode] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const body: Record<string, string | boolean> = { login: String(f.get("login") ?? ""), password: String(f.get("password") ?? "") };
    const code = String(f.get("code") ?? "").trim();
    if (code) {
      body.code = code;
      body.remember = f.get("remember") === "on";
    }
    setPending(true);
    setError(null);
    try {
      const res = await fetch("/api/v1/session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      if (res.ok) {
        // Bersihkan cache klien sebelum masuk: pengguna sebelumnya di tab ini tidak boleh meninggalkan jejak.
        window.sessionStorage.clear();
        const ok = (await res.json().catch(() => ({}))) as { password_change_required?: boolean };
        router.replace(ok.password_change_required ? "/masuk/sandi" : next);
        router.refresh();
        return;
      }
      const j = (await res.json().catch(() => ({}))) as { error?: Fail };
      if (res.status === 429) {
        const wait = Number(res.headers.get("retry-after"));
        setError(Number.isFinite(wait) && wait > 0 ? `Terlalu banyak percobaan. Coba lagi dalam ${wait > 90 ? `${Math.ceil(wait / 60)} menit` : `${wait} detik`}.` : "Terlalu banyak percobaan. Coba lagi nanti.");
      } else if (j.error?.code === "MFA_CODE_REQUIRED") {
        setNeedCode(true);
        setError("Masukkan kode 6 digit dari aplikasi autentikator Anda, atau salah satu kode cadangan.");
      } else if (res.status === 403 && j.error?.message) {
        // Akun tanpa akses toko, atau sandi sementara yang sudah dipakai/kedaluwarsa.
        setError(j.error.message);
      } else {
        setError("Login atau sandi salah.");
      }
    } catch {
      setError("Tidak bisa terhubung ke server. Coba lagi.");
    } finally {
      setPending(false);
    }
  }

  return (
    <form className={styles.form} method="post" onSubmit={submit} noValidate>
      <div className={styles.field}>
        <label htmlFor="login">Login</label>
        <input id="login" name="login" type="text" className={styles.input} autoComplete="username" autoCapitalize="none" spellCheck={false} required readOnly={pending} />
      </div>
      <div className={styles.field}>
        <label htmlFor="password">Sandi</label>
        <input id="password" name="password" type="password" className={styles.input} autoComplete="current-password" required readOnly={pending} />
      </div>
      {needCode && (
        <div className={styles.field}>
          <label htmlFor="code">Kode verifikasi</label>
          <input id="code" name="code" type="text" className={`${styles.input} ${styles.mono}`} inputMode="text" autoComplete="one-time-code" autoCapitalize="none" spellCheck={false} required autoFocus readOnly={pending} aria-describedby="code-hint" />
          <small id="code-hint">Kode 6 digit atau kode cadangan sekali pakai.</small>
        </div>
      )}
      {needCode && (
        <label className={styles.check}>
          <input type="checkbox" name="remember" defaultChecked />
          Ingat perangkat ini selama 30 hari
        </label>
      )}
      <button type="submit" className={styles.primary} disabled={pending}>
        {pending ? "Memeriksa..." : "Masuk"}
      </button>
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
    </form>
  );
}
