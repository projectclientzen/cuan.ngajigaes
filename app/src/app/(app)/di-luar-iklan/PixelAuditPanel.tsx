"use client";

import { useState } from "react";
import { RefreshCw } from "lucide-react";
import { Button, Notice, Panel } from "@/components/ui";
import { PIXEL_WARN_PCT } from "@/domain/pixel-audit";
import { fmtDateTime, num, pct, rp } from "@/domain/format";
import { mutate } from "@/features/crm/mutate";
import type { PixelAudit } from "@/types/api";

/** Catatan kualitas data: berapa event Purchase Meta yang berasal dari order belum lunas. */
export function PixelAuditPanel({ audit, canCheck, onChecked, className }: { audit: PixelAudit | null; canCheck: boolean; onChecked: () => void; className?: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function periksa() {
    setBusy(true);
    setError(null);
    try {
      await mutate<PixelAudit>("/api/v1/ads/outside/pixel-audit", "POST", {});
      onChecked();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Audit pixel gagal. Coba lagi.");
    } finally {
      setBusy(false);
    }
  }

  const share = audit?.unpaid_share_pct ?? null;
  const total = audit ? audit.paid_purchase + audit.paid_no_purchase + audit.unpaid_purchase + audit.unpaid_no_purchase + audit.unknown : 0;

  return (
    <Panel
      title="Kualitas data pixel"
      pad
      className={className}
      action={
        canCheck ? (
          <Button size="small" icon={<RefreshCw size={15} aria-hidden="true" />} onClick={periksa} disabled={busy}>
            {busy ? "Memeriksa…" : "Periksa sekarang"}
          </Button>
        ) : null
      }
    >
      {error ? (
        <Notice tone="red" live>
          {error}
        </Notice>
      ) : null}
      {!audit ? (
        <p>Belum pernah diperiksa.</p>
      ) : (
        <>
          <p>
            <b>
              {share === null
                ? "Tidak bisa dihitung: tidak ada order dengan is_purchase_fb yang terbaca (30 hari)."
                : `${pct(share)} event Purchase Meta berasal dari order yang belum lunas (30 hari).`}
            </b>{" "}
            Dugaan, perlu konfirmasi: arti is_purchase_fb belum dijelaskan dokumen Scalev.
          </p>
          {share !== null && share > PIXEL_WARN_PCT ? (
            <Notice tone="amber">
              {`Lebih dari ${PIXEL_WARN_PCT}%: nilai pembelian menurut Meta (lapis 2 dan 3) terlalu tinggi.`}
              {audit.unpaid_purchase_value === null ? "" : ` Order belum lunas yang ikut terkirim bernilai ${rp(Number(audit.unpaid_purchase_value))}.`}
            </Notice>
          ) : null}
          <p>
            <small>
              {`Lunas: ${num(audit.paid_purchase)} terkirim, ${num(audit.paid_no_purchase)} tidak. Belum lunas: ${num(audit.unpaid_purchase)} terkirim, ${num(audit.unpaid_no_purchase)} tidak.`}
              {audit.unknown ? ` Tidak terbaca: ${num(audit.unknown)} dari ${num(total)} order.` : ""}
              {audit.truncated ? " Batas halaman tercapai, angka belum mencakup semua order." : ""}
              {` Order belum lunas masih bisa dibayar. Diperiksa ${fmtDateTime(audit.checked_at)}${audit.simulated ? " (data simulasi)" : ""}.`}
            </small>
          </p>
        </>
      )}
    </Panel>
  );
}
