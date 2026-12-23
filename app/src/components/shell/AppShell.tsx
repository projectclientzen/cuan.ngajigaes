"use client";

import { Bell, ChevronDown, ChevronRight, LogOut, Menu, PanelsTopLeft, Search, X } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { LiveIndicator } from "@/features/live/LiveIndicator";
import { LiveProvider } from "@/features/live/LiveProvider";
import { AlarmBanner } from "./AlarmBanner";
import { Wordmark } from "./Wordmark";
import { NAV_GROUPS, navForPath } from "./nav";
import { ProfileMenuExtras, type ProfileStore } from "./ProfileMenuExtras";
import { SearchDialog } from "./SearchDialog";
import styles from "./shell.module.css";

export interface ShellSource {
  name: string;
  /** Teks kecil di kanan, mis. "23.59" atau "Tertunda". */
  note: string;
  warn: boolean;
}

export interface ShellProps {
  user: { name: string; initials: string; roleLabel: string };
  simulation: boolean;
  pipelineCount?: number;
  sources: ShellSource[];
  /** Toko yang boleh diakses dan toko aktif; pemilih tampil bila lebih dari satu. */
  stores?: ProfileStore[];
  activeStoreId?: string;
  /** Tautan verifikasi dua langkah (hanya test/live). */
  mfaLink?: boolean;
  /** Tampilkan pita alarm kritis (peran yang boleh membaca pengaturan). */
  alarms?: boolean;
  children: ReactNode;
}

export function AppShell({ user, simulation, pipelineCount, sources, stores = [], activeStoreId = "", mfaLink = false, alarms = false, children }: ShellProps) {
  const pathname = usePathname();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const burger = useRef<HTMLButtonElement>(null);
  const closeBtn = useRef<HTMLButtonElement>(null);
  const profileBtn = useRef<HTMLButtonElement>(null);
  const page = navForPath(pathname);

  const closeDrawer = useCallback(() => {
    setOpen(false);
    burger.current?.focus();
  }, []);

  useEffect(() => {
    if (open) closeBtn.current?.focus();
  }, [open]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSearchOpen(true);
      } else if (e.key === "Escape") {
        if (menuOpen) {
          setMenuOpen(false);
          profileBtn.current?.focus();
        } else if (open && !searchOpen) closeDrawer();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, menuOpen, searchOpen, closeDrawer]);

  async function logout() {
    await fetch("/api/v1/session", { method: "DELETE" });
    // Kata kunci pencarian (bisa nama pelanggan) tidak boleh terbawa ke peran berikutnya di tab yang sama.
    window.sessionStorage.clear();
    router.replace("/masuk");
    router.refresh();
  }

  return (
    <LiveProvider>
    <div className={open ? styles.open : undefined}>
      <a href="#main" className={styles.skip}>
        Lewati ke konten
      </a>
      <aside id="side" className={styles.side} aria-label="Navigasi utama">
        <div className={styles.brand}>
          <Link href="/ringkasan" className={styles.brandLink}>
            <Wordmark height={30} />
          </Link>
          <button ref={closeBtn} type="button" className={`${styles.icon} ${styles.close}`} aria-label="Tutup menu" onClick={closeDrawer}>
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        <nav className={styles.navwrap}>
          {NAV_GROUPS.map((g) => (
            <div key={g.title} role="group" aria-label={g.title}>
              <div className={styles.navtitle} aria-hidden="true">
                {g.title}
              </div>
              {g.items.map((i) => {
                const active = page?.key === i.key;
                return (
                  <Link key={i.key} href={i.href} className={`${styles.nav} ${active ? styles.active : ""}`} aria-current={active ? "page" : undefined} onClick={() => setOpen(false)}>
                    <i.icon size={18} strokeWidth={1.8} aria-hidden="true" />
                    {i.label}
                    {i.key === "pipeline" && pipelineCount != null && <span className={styles.count}>{pipelineCount}</span>}
                  </Link>
                );
              })}
            </div>
          ))}
        </nav>
        <Link href="/pengaturan" className={styles.sourcebox} aria-label="Status integrasi, buka pengaturan">
          <strong>
            Integrasi <ChevronRight size={14} aria-hidden="true" />
          </strong>
          {sources.map((s) => (
            <span key={s.name}>
              <i className={`${styles.dot} ${s.warn ? styles.warn : ""}`} aria-hidden="true" />
              {s.name}
              <small>{s.note}</small>
            </span>
          ))}
        </Link>
        <div className={styles.profileWrap}>
          {menuOpen && (
            <div className={styles.menu}>
              <ProfileMenuExtras stores={stores} activeStoreId={activeStoreId} mfaLink={mfaLink} />
              <button type="button" className={styles.menuItem} onClick={logout}>
                <LogOut size={17} aria-hidden="true" />
                Keluar
              </button>
            </div>
          )}
          <button ref={profileBtn} type="button" className={styles.profile} aria-haspopup="true" aria-expanded={menuOpen} onClick={() => setMenuOpen((v) => !v)}>
            <span className={styles.avatar} aria-hidden="true">
              {user.initials}
            </span>
            <span>
              <b>{user.name}</b>
              <small>{user.roleLabel}</small>
            </span>
            <ChevronDown size={16} aria-hidden="true" />
          </button>
        </div>
      </aside>
      <div className={styles.veil} onClick={closeDrawer} aria-hidden="true" />

      <div className={styles.shell}>
        <header className={styles.header}>
          <button ref={burger} type="button" className={`${styles.icon} ${styles.tablet}`} aria-label="Buka menu" aria-expanded={open} aria-controls="side" onClick={() => setOpen(true)}>
            <Menu size={18} aria-hidden="true" />
          </button>
          <nav className={styles.crumb} aria-label="Breadcrumb">
            <PanelsTopLeft size={17} aria-hidden="true" />
            <span>Dashboard</span>
            <ChevronRight size={13} aria-hidden="true" />
            <strong aria-current="page">{page?.label ?? "Ringkasan"}</strong>
          </nav>
          <div className={styles.mbrand}>
            <Wordmark height={22} />
          </div>
          <div className={styles.grow} />
          <button type="button" className={styles.search} onClick={() => setSearchOpen(true)} aria-label="Cari menu, produk" aria-keyshortcuts="Meta+K Control+K">
            <Search size={16} aria-hidden="true" />
            <span>Cari menu, produk...</span>
            <kbd>⌘ K</kbd>
          </button>
          <LiveIndicator />
          {simulation && (
            <span className={styles.demo}>
              <i aria-hidden="true" />
              Data simulasi
            </span>
          )}
          <span className={styles.vert} aria-hidden="true" />
          {/* Panel notifikasi belum dibangun; tombol dinonaktifkan agar tidak menjadi kontrol palsu. */}
          <button type="button" className={`${styles.icon} ${styles.bell}`} aria-label="Notifikasi (belum ada)" disabled>
            <Bell aria-hidden="true" />
          </button>
        </header>
        <main id="main" className={styles.main} tabIndex={-1}>
          {alarms && <AlarmBanner />}
          {children}
        </main>
      </div>
      <SearchDialog open={searchOpen} onClose={() => setSearchOpen(false)} />
    </div>
    </LiveProvider>
  );
}
