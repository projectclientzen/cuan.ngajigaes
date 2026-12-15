"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { ROLE_LABEL, type Role } from "@/domain/permissions";
import styles from "./login.module.css";

const OTHERS: Role[] = ["marketing", "cs", "finance", "viewer"];

export function LoginForm({ next }: { next: string }) {
  const router = useRouter();
  const [pending, setPending] = useState<Role | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function enter(role: Role) {
    setPending(role);
    setError(null);
    try {
      const res = await fetch("/api/v1/session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ role }) });
      if (!res.ok) throw new Error();
      router.replace(next);
      router.refresh();
    } catch {
      setError("Tidak bisa masuk ke simulasi. Coba lagi.");
      setPending(null);
    }
  }

  return (
    <>
      <button type="button" className={styles.primary} disabled={pending !== null} onClick={() => enter("owner")}>
        {pending === "owner" ? "Masuk..." : "Masuk ke simulasi"}
      </button>
      <div className={styles.others}>
        <h2>Coba peran lain (untuk uji)</h2>
        <p>Setiap peran melihat batas akses yang berbeda.</p>
        <div className={styles.grid}>
          {OTHERS.map((r) => (
            <button key={r} type="button" className={styles.secondary} disabled={pending !== null} onClick={() => enter(r)}>
              {ROLE_LABEL[r]}
            </button>
          ))}
        </div>
      </div>
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
    </>
  );
}
