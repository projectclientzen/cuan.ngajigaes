"use client";

import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import styles from "./backlink.module.css";

/** "← Halaman sebelumnya": memakai riwayat browser bila ada (filter dan halaman pulih), selain itu tautan biasa. */
export function BackLink({ href, label }: { href: string; label: string }) {
  const router = useRouter();
  return (
    <Link
      href={href}
      className={styles.back}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        if (window.history.length > 1 && document.referrer.startsWith(window.location.origin)) {
          e.preventDefault();
          router.back();
        }
      }}
    >
      <ArrowLeft size={16} aria-hidden="true" />
      {label}
    </Link>
  );
}
