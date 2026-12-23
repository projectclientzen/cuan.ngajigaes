"use client";

import { ShieldAlert } from "lucide-react";
import type { ReactNode } from "react";
import { Button, Notice, Panel, WarningBanner } from "@/components/ui";
import { fmtTime } from "@/domain/format";
import type { SourceStatus } from "@/types/api";
import type { ApiRequestError } from "./api";
import styles from "./shared.module.css";

/** Panel "Akses dibatasi": menjelaskan batas peran tanpa menampilkan data. */
export function Forbidden({ what }: { what: string }) {
  return (
    <Panel aria-label="Akses dibatasi" pad>
      <div className={styles.forbidden}>
        <ShieldAlert size={22} aria-hidden="true" />
        <div>
          <h2>Akses dibatasi</h2>
          <p>Peran Anda saat ini tidak mencakup {what}. Hubungi pemilik bila Anda memerlukan akses ini.</p>
        </div>
      </div>
    </Panel>
  );
}

/** Kegagalan memuat: Notice merah + tombol "Coba lagi". 403 menjadi panel Akses dibatasi. */
export function LoadError({ error, onRetry, what }: { error: ApiRequestError; onRetry: () => void; what: string }) {
  if (error.kind === "forbidden") return <Forbidden what={what} />;
  return (
    <div className={styles.errorBox}>
      <Notice tone="red" live>
        {error.kind === "not_found" ? error.message : `Gagal memuat ${what}. ${error.message}`}
      </Notice>
      {error.kind !== "not_found" ? <Button onClick={onRetry}>Coba lagi</Button> : null}
    </div>
  );
}

/** Pita kuning bila Meta tertunda; null bila normal. */
export function MetaBanner({ meta }: { meta: SourceStatus | undefined }) {
  if (!meta || (meta.status !== "stale" && meta.status !== "error")) return null;
  const at = meta.last_success_at ? fmtTime(meta.last_success_at) : "—";
  return <WarningBanner href="/pengaturan">{`Biaya Meta terakhir ${at} WIB. Laba sementara, saran iklan ditahan.`}</WarningBanner>;
}

/** Nilai pembelian Meta live yang belum dicocokkan dengan Ads Manager. */
export const UNVALIDATED_NOTE = "Nilai pembelian menurut Meta belum tervalidasi di akun asli. Cocokkan dengan Ads Manager sebelum dipakai.";

export function Stack({ children }: { children: ReactNode }) {
  return <div className={styles.stack}>{children}</div>;
}
