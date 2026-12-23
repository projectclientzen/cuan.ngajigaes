"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import styles from "../login.module.css";

interface Props {
  enrolled: boolean;
  verifiedAt: string | null;
  recoveryLeft: number;
  /** Sesi pemilik yang belum lolos: dashboard tertutup, jalan lain hanya keluar. */
  wajib: boolean;
}

async function post(path: string, body?: unknown): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
  const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });
  return { ok: res.ok, status: res.status, data: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}

const errMsg = (d: Record<string, unknown>, fallback: string) => ((d.error as { message?: string } | undefined)?.message ?? fallback);

/** Pendaftaran TOTP (rahasia teks + URI otpauth) dan verifikasi step-up. Kode cadangan hanya tampil sekali. */
export function MfaPanel({ enrolled: initialEnrolled, verifiedAt: initialVerified, recoveryLeft, wajib }: Props) {
  const router = useRouter();
  const [enrolled, setEnrolled] = useState(initialEnrolled);
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [verified, setVerified] = useState<string | null>(initialVerified);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function start() {
    setBusy(true);
    setError(null);
    const r = await post("/api/v1/auth/mfa/enroll");
    setBusy(false);
    if (!r.ok) return setError(errMsg(r.data, "Tidak bisa memulai pendaftaran."));
    setSetup({ secret: String(r.data.secret), uri: String(r.data.otpauth_uri) });
  }

  async function confirm(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const code = String(new FormData(e.currentTarget).get("code") ?? "").trim();
    setBusy(true);
    setError(null);
    const r = await post("/api/v1/auth/mfa/confirm", { code });
    setBusy(false);
    if (!r.ok) return setError(errMsg(r.data, "Kode tidak cocok."));
    setCodes(r.data.recovery_codes as string[]);
    setVerified(String(r.data.verified_at));
    setEnrolled(true);
    setSetup(null);
  }

  async function verify(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const code = String(new FormData(e.currentTarget).get("code") ?? "").trim();
    setBusy(true);
    setError(null);
    const r = await post("/api/v1/auth/mfa/verify", { code });
    setBusy(false);
    if (!r.ok) return setError(errMsg(r.data, "Kode salah."));
    setVerified(String(r.data.verified_at));
  }

  async function logout() {
    await fetch("/api/v1/session", { method: "DELETE" });
    window.sessionStorage.clear();
    router.replace("/masuk");
    router.refresh();
  }

  return (
    <>
      {wajib && !verified && <p>Akun pemilik wajib memakai verifikasi dua langkah. Dashboard terbuka setelah kodenya benar.</p>}
      {codes && (
        <>
          <p className={styles.ok} role="status">
            MFA aktif. Simpan kode cadangan ini sekarang; masing-masing hanya berlaku sekali dan tidak akan ditampilkan lagi.
          </p>
          <ul className={styles.codes} aria-label="Kode cadangan">
            {codes.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
        </>
      )}

      {!enrolled && !setup && (
        <>
          <p>Aksi sensitif (ubah target, ekspor data, ubah pengaturan atau akses, tandai lunas) meminta kode dari aplikasi autentikator.</p>
          <button type="button" className={styles.primary} style={{ marginTop: 18 }} onClick={start} disabled={busy}>
            {busy ? "Menyiapkan..." : "Mulai pendaftaran"}
          </button>
        </>
      )}

      {setup && (
        <form className={styles.form} method="post" onSubmit={confirm} noValidate>
          <ol className={styles.steps}>
            <li>Buka aplikasi autentikator (Google Authenticator, 1Password, Authy, dan sejenisnya) lalu tambahkan akun dengan kunci berikut.</li>
          </ol>
          <code className={styles.secret} aria-label="Kunci rahasia autentikator">
            {setup.secret}
          </code>
          <small>
            Jenis: berbasis waktu (TOTP), 6 digit, 30 detik. Perangkat yang mendukung tautan dapat memakai{" "}
            <a href={setup.uri} className={styles.link} style={{ marginTop: 0 }}>
              tautan otpauth
            </a>
            . Jangan bagikan kunci ini.
          </small>
          <div className={styles.field}>
            <label htmlFor="code">Kode 6 digit untuk konfirmasi</label>
            <input id="code" name="code" className={`${styles.input} ${styles.mono}`} inputMode="numeric" pattern="\d{6}" maxLength={6} autoComplete="one-time-code" required autoFocus />
          </div>
          <button type="submit" className={styles.primary} disabled={busy}>
            {busy ? "Memeriksa..." : "Konfirmasi dan aktifkan"}
          </button>
        </form>
      )}

      {enrolled && !codes && (
        <form className={styles.form} method="post" onSubmit={verify} noValidate>
          <p>
            {verified ? `Terakhir diverifikasi ${new Date(verified).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Jakarta" })} WIB.` : "Belum diverifikasi pada sesi ini."} Sisa kode cadangan: {recoveryLeft}.
          </p>
          <div className={styles.field}>
            <label htmlFor="vcode">Kode verifikasi</label>
            <input id="vcode" name="code" className={`${styles.input} ${styles.mono}`} autoComplete="one-time-code" autoCapitalize="none" spellCheck={false} required />
            <small>Kode 6 digit dari aplikasi autentikator, atau kode cadangan.</small>
          </div>
          <button type="submit" className={styles.primary} disabled={busy}>
            {busy ? "Memeriksa..." : "Verifikasi"}
          </button>
        </form>
      )}

      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
      {verified && !error && (
        <p className={styles.ok} role="status">
          Sesi ini terverifikasi. Aksi sensitif dapat dilanjutkan beberapa menit ke depan.
        </p>
      )}
      {wajib && !verified ? (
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
