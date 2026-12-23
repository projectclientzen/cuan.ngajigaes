"use client";

import { Check, KeyRound, ShieldCheck, Store } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import styles from "./profile-extras.module.css";

export interface ProfileStore {
  id: string;
  name: string;
}

/** Pemilih toko (hanya bila lebih dari satu) dan tautan sandi dan verifikasi dua langkah di menu profil. Toko dipilih lewat server. */
export function ProfileMenuExtras({ stores, activeStoreId, mfaLink }: { stores: ProfileStore[]; activeStoreId: string; mfaLink: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function choose(id: string) {
    if (id === activeStoreId || busy) return;
    setBusy(id);
    setError(null);
    try {
      const res = await fetch("/api/v1/session/store", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ store_id: id }) });
      if (!res.ok) throw new Error();
      // Kata kunci pencarian dan data toko sebelumnya tidak boleh terbawa ke toko baru.
      window.sessionStorage.clear();
      router.replace("/ringkasan");
      router.refresh();
      setBusy(null);
    } catch {
      setError("Tidak bisa berganti toko. Coba lagi.");
      setBusy(null);
    }
  }

  if (stores.length <= 1 && !mfaLink) return null;
  return (
    <div className={styles.extras}>
      {stores.length > 1 && (
        <div role="group" aria-label="Pilih toko">
          <div className={styles.title}>
            <Store size={14} aria-hidden="true" /> Toko
          </div>
          {stores.map((s) => (
            <button key={s.id} type="button" className={styles.item} aria-pressed={s.id === activeStoreId} disabled={busy !== null} onClick={() => choose(s.id)}>
              <span>{s.name}</span>
              {s.id === activeStoreId && <Check size={15} aria-hidden="true" />}
            </button>
          ))}
          {error && (
            <p className={styles.error} role="alert">
              {error}
            </p>
          )}
        </div>
      )}
      {mfaLink && (
        <>
          <Link href="/masuk/sandi" className={styles.item}>
            <span>
              <KeyRound size={15} aria-hidden="true" /> Ganti sandi
            </span>
          </Link>
          <Link href="/masuk/mfa" className={styles.item}>
            <span>
              <ShieldCheck size={15} aria-hidden="true" /> Verifikasi dua langkah
            </span>
          </Link>
        </>
      )}
    </div>
  );
}
