"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { fmtDate, fmtDateTime } from "@/domain/format";
import type { TrustedDevice } from "@/server/trusted-device";
import styles from "../login.module.css";

/** Perangkat yang boleh masuk tanpa kode. Mencabut tidak butuh kode. */
export function DeviceList({ devices }: { devices: TrustedDevice[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function revoke(body: { id: string } | { all: true }) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/v1/auth/devices", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      if (!res.ok) throw new Error();
      router.refresh();
    } catch {
      setError("Perangkat belum dicabut. Coba lagi.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={styles.others} aria-labelledby="perangkat">
      <h2 id="perangkat">Perangkat tepercaya</h2>
      {devices.length === 0 ? (
        <p>Tidak ada. Centang &quot;Ingat perangkat ini&quot; saat masuk dengan kode untuk menambahkannya.</p>
      ) : (
        <>
          <ul className={styles.devices}>
            {devices.map((d) => (
              <li key={d.id}>
                <span>
                  {d.label}
                  {d.current ? " (perangkat ini)" : ""}
                  <small>{d.last_used_at ? `Terakhir dipakai ${fmtDateTime(d.last_used_at)}` : "Belum dipakai masuk"}</small>
                  <small>Kedaluwarsa {fmtDate(d.expires_at)}</small>
                </span>
                <button type="button" className={styles.secondary} disabled={busy} onClick={() => revoke({ id: d.id })} aria-label={`Cabut ${d.label}`}>
                  Cabut
                </button>
              </li>
            ))}
          </ul>
          <button type="button" className={styles.secondary} style={{ marginTop: 10 }} disabled={busy} onClick={() => revoke({ all: true })}>
            Cabut semua
          </button>
        </>
      )}
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
