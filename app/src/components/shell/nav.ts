import {
  BookOpen,
  ChartNoAxesCombined,
  ChartPie,
  Database,
  LayoutDashboard,
  Send,
  Settings,
  Target,
  Users,
  Wallet,
  Network,
  Workflow,
  type LucideIcon,
} from "lucide-react";

export interface NavItem {
  key: string;
  href: string;
  label: string;
  icon: LucideIcon;
}

export const NAV_GROUPS: { title: string; items: NavItem[] }[] = [
  {
    title: "DASHBOARD",
    items: [
      { key: "ringkasan", href: "/ringkasan", label: "Ringkasan", icon: LayoutDashboard },
      { key: "keuangan", href: "/keuangan", label: "Keuangan", icon: Wallet },
      { key: "target", href: "/target", label: "Target bulanan", icon: Target },
    ],
  },
  {
    title: "MARKETING",
    items: [
      { key: "produk", href: "/produk", label: "Produk & tes", icon: BookOpen },
      { key: "iklan", href: "/iklan", label: "Performa iklan", icon: ChartNoAxesCombined },
      { key: "di-luar-iklan", href: "/di-luar-iklan", label: "Di luar iklan", icon: ChartPie },
    ],
  },
  {
    title: "CRM",
    items: [
      { key: "kontak", href: "/kontak", label: "Kontak", icon: Users },
      { key: "pipeline", href: "/pipeline", label: "Pipeline CRM", icon: Workflow },
      { key: "peta", href: "/peta-produk", label: "Peta Produk", icon: Network },
      { key: "broadcast", href: "/broadcast", label: "Broadcast", icon: Send },
    ],
  },
  {
    title: "LAINNYA",
    items: [
      { key: "data", href: "/data", label: "Penjelajah data", icon: Database },
      { key: "pengaturan", href: "/pengaturan", label: "Pengaturan", icon: Settings },
    ],
  },
];

export const NAV_ITEMS: NavItem[] = NAV_GROUPS.flatMap((g) => g.items);

export function navForPath(pathname: string): NavItem | undefined {
  // Eksperimen (FE06) tinggal di bawah menu Produk & tes.
  if (pathname === "/eksperimen" || pathname.startsWith("/eksperimen/")) return NAV_ITEMS.find((i) => i.key === "produk");
  return NAV_ITEMS.find((i) => pathname === i.href || pathname.startsWith(i.href + "/"));
}
