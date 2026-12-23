"use client";

import { ArrowRight, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { alarmStrip } from "@/domain/alarm-strip";
import { useApi } from "@/features/api";
import type { AlertsResponse } from "@/types/ops";
import styles from "./shell.module.css";

/**
 * Pita alarm di semua halaman: satu-satunya kanal alarm (ralat B5.1). Dimuat ulang saat pindah halaman dan saat aplikasi
 * dibuka lagi dari latar. Sengaja tanpa polling berkala agar sesi menganggur tetap berakhir.
 */
export function AlarmBanner() {
  const pathname = usePathname();
  const { data, reload } = useApi<AlertsResponse>("/api/v1/alerts?peek=1", { revalidateOn: ["source"] });
  const [kept, setKept] = useState<AlertsResponse | null>(null);
  if (data && data !== kept) setKept(data);
  const seen = useRef(pathname);

  useEffect(() => {
    if (seen.current === pathname) return;
    seen.current = pathname;
    reload();
  }, [pathname, reload]);
  useEffect(() => {
    const onVisible = () => document.visibilityState === "visible" && reload();
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [reload]);

  const view = data ?? kept;
  const text = view ? alarmStrip(view) : null;
  if (!text) return null;
  return (
    <div className={styles.alarm} role="alert" data-testid="pita-alarm">
      <TriangleAlert size={17} aria-hidden="true" />
      <span>{text}</span>
      <Link href="/pengaturan#alarm">
        Lihat alarm
        <ArrowRight size={15} aria-hidden="true" />
      </Link>
    </div>
  );
}
