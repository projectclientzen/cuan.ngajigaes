"use client";

import { X } from "lucide-react";
import { useEffect, useId, useRef, type MouseEvent, type ReactNode } from "react";
import styles from "./Dialog.module.css";

export interface DialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  /** Lebar: "md" = min(472px,94vw), "lg" = min(640px,94vw). */
  size?: "md" | "lg";
  /** Formulir panjang: panel layar penuh di ponsel (≤767px). */
  fullOnMobile?: boolean;
  className?: string;
}

let lockCount = 0;

/** Dialog modal native <dialog>. Escape/klik latar menutup, fokus kembali ke pemicu. */
export function Dialog({ open, onClose, title, children, size = "md", fullOnMobile = false, className }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const onCloseRef = useRef(onClose);
  const silent = useRef(false);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) {
      trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      el.showModal();
      lockCount++;
      document.body.style.overflow = "hidden";
      return () => {
        lockCount = Math.max(0, lockCount - 1);
        if (lockCount === 0) document.body.style.overflow = "";
        if (el.open) {
          silent.current = true;
          el.close();
        }
        const t = trigger.current;
        trigger.current = null;
        if (t && t.isConnected) t.focus();
      };
    }
  }, [open]);

  function onBackdrop(e: MouseEvent<HTMLDialogElement>) {
    if (e.target !== e.currentTarget) return;
    const r = e.currentTarget.getBoundingClientRect();
    const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
    if (!inside) onCloseRef.current();
  }

  const cls = [styles.dialog, size === "lg" ? styles.lg : "", fullOnMobile ? styles.full : "", className ?? ""].filter(Boolean).join(" ");
  return (
    <dialog ref={ref} className={cls} aria-labelledby={titleId} onClose={() => {
        if (silent.current) silent.current = false;
        else onCloseRef.current();
      }}
      onClick={onBackdrop}>
      {open ? (
        <>
          <div className={styles.head}>
            <h2 id={titleId}>{title}</h2>
            <button type="button" className={styles.close} aria-label="Tutup" onClick={() => onCloseRef.current()}>
              <X size={18} aria-hidden="true" />
            </button>
          </div>
          <div className={styles.body}>{children}</div>
        </>
      ) : null}
    </dialog>
  );
}
