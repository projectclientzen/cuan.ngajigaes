import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { Wordmark } from "@/components/shell/Wordmark";
import { currentContext } from "@/server/auth";
import { mfaStatus } from "@/server/auth-mfa";
import { getPool } from "@/server/db/pool";
import { getEnv } from "@/server/env";
import { DEVICE_COOKIE, listTrustedDevices } from "@/server/trusted-device";
import styles from "../login.module.css";
import { DeviceList } from "./DeviceList";
import { MfaPanel } from "./MfaPanel";

export const metadata: Metadata = { title: "Verifikasi dua langkah" };

export default async function MfaPage() {
  const ctx = await currentContext();
  if (!ctx) redirect("/masuk");
  const demo = getEnv().mode === "demo";
  const st = demo ? null : await mfaStatus(getPool(), ctx.user.id);
  // Sesi pemilik yang belum lolos kode tidak melihat daftar perangkat.
  const devices = demo || ctx.mustVerifyMfa ? null : await listTrustedDevices(getPool(), ctx.user.id, (await cookies()).get(DEVICE_COOKIE)?.value ?? null);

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
        {devices && <DeviceList devices={devices} />}
      </main>
    </div>
  );
}
