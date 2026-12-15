"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { NAV_ITEMS } from "./nav";
import styles from "./search.module.css";

/** Pencarian cepat menu (⌘K / Ctrl K). Pencarian produk dan ID order menyusul bersama API pencarian. */
export function SearchDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [q, setQ] = useState("");
  const router = useRouter();

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  const items = NAV_ITEMS.filter((i) => i.label.toLowerCase().includes(q.trim().toLowerCase()));

  function go(href: string) {
    setQ("");
    onClose();
    router.push(href);
  }

  return (
    <dialog ref={ref} className={styles.dialog} aria-label="Cari menu" onClose={() => { setQ(""); onClose(); }}>
      <input
        type="search"
        autoFocus
        placeholder="Cari menu..."
        aria-label="Cari menu"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && items[0]) go(items[0].href);
          if (e.key === "ArrowDown") (ref.current?.querySelector("a,button[data-item]") as HTMLElement | null)?.focus();
        }}
      />
      <ul className={styles.list}>
        {items.map((i) => (
          <li key={i.key}>
            <button
              data-item
              className={styles.item}
              onClick={() => go(i.href)}
              onKeyDown={(e) => {
                const t = e.currentTarget.closest("li");
                if (e.key === "ArrowDown") (t?.nextElementSibling?.querySelector("button") as HTMLElement | null)?.focus();
                if (e.key === "ArrowUp") (t?.previousElementSibling?.querySelector("button") as HTMLElement | null)?.focus();
              }}
            >
              <i.icon size={17} aria-hidden="true" />
              {i.label}
            </button>
          </li>
        ))}
      </ul>
      {items.length === 0 && <p className={styles.empty}>Tidak ada menu yang cocok.</p>}
    </dialog>
  );
}
