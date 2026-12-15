"use client";

import { useState } from "react";
import { Download, Plus } from "lucide-react";
import { Button, Dialog, Pager, SearchInput, Tabs, pageWindow, useToast } from "@/components/ui";
import styles from "./gallery.module.css";

const TABS = [
  { value: "semua", label: "Semua" },
  { value: "aktif", label: "Aktif" },
  { value: "diuji", label: "Diuji" },
  { value: "siap", label: "Siap" },
];

export function InteractiveDemo() {
  const [tab, setTab] = useState("semua");
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(0);
  const toast = useToast();
  const w = pageWindow(page, 10, 523);
  return (
    <div className={styles.stack}>
      <div className={styles.toolbar}>
        <Tabs label="Filter status produk" items={TABS} value={tab} onChange={setTab} />
        <SearchInput label="Cari order, pelanggan, produk" value={q} onChange={setQ} />
      </div>
      <div className={styles.toolbar}>
        <Button variant="primary" icon={<Download size={17} aria-hidden="true" />} onClick={() => toast.show("Ekspor disimulasikan. Tidak ada file dibuat.")}>
          Ekspor
        </Button>
        <Button icon={<Plus size={17} aria-hidden="true" />} onClick={() => setOpen(true)}>
          Buka dialog
        </Button>
        <Button size="small" onClick={() => toast.show("Tersimpan")}>
          Tampilkan toast
        </Button>
        <Button variant="link" onClick={() => toast.show("Tautan")}>
          Tombol tautan
        </Button>
        <Button disabled>Nonaktif</Button>
        <Button tone="danger">Hentikan</Button>
      </div>
      <Dialog open={open} onClose={() => setOpen(false)} title="Contoh dialog">
        <p>Dialog modal native. Escape atau klik latar menutup, fokus kembali ke tombol pemicu.</p>
        <Button variant="primary" wide onClick={() => setOpen(false)}>
          Selesai
        </Button>
      </Dialog>
      <div className={styles.pagerBox}>
        <Pager {...w} onPrev={() => setPage((p) => p - 1)} onNext={() => setPage((p) => p + 1)} />
      </div>
    </div>
  );
}
