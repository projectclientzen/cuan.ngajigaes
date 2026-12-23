import raw from "@/demo/demo.json";
import { DEMO_NOW_ISO } from "@/domain/clock";
import type { SourceKey, SourceStatus } from "@/types/api";
import { demoMetaClaim } from "@/demo/meta-purchase";
import { DEMO_STORE } from "@/demo/users";
import { StoreNotFoundError, type RawAd, type RawContact, type RawFinanceParams, type RawInsight, type RawOrder, type RawProduct, type RawTask, type Repository } from "./types";

// JSON diimpor statis; tidak ada pembacaan berkas berdasarkan input pengguna dan tidak ada panggilan jaringan.
const d = raw as unknown as {
  sources: Record<string, string>;
  goal: number;
  adBudget: number;
  products: RawProduct[];
  ads: RawAd[];
  contacts: RawContact[];
  orders: RawOrder[];
  insights: RawInsight[];
  tasks: RawTask[];
  finance: RawFinanceParams;
  flows: unknown[];
};

const DAY = DEMO_NOW_ISO.slice(0, 10);
const at = (hhmm: string) => `${DAY}T${hhmm.replace(".", ":")}:00+07:00`;

const insights: RawInsight[] = d.insights.map((i) => ({ ...i, ...demoMetaClaim(i.ad, i.spend) }));

export function createDemoRepository(): Repository {
  const sources: Record<SourceKey, SourceStatus> = {
    scalev: { status: "live", last_success_at: at(d.sources.Scalev ?? "23.59") },
    meta: { status: "live", last_success_at: at(d.sources["Meta Ads"] ?? "23.30") },
    woowa: { status: "connected", last_success_at: at(d.sources.WooWa ?? "23.58") },
  };
  // Repository demo hanya melayani satu toko sintetis; toko lain ditolak agar kontrak "storeId wajib" sama dengan Postgres.
  const only = <T>(storeId: string, v: () => T): T => {
    if (storeId !== DEMO_STORE.id) throw new StoreNotFoundError(storeId);
    return v();
  };
  return {
    getProducts: async (s) => only(s, () => d.products),
    getAds: async (s) => only(s, () => d.ads),
    getOrders: async (s) => only(s, () => d.orders),
    getContacts: async (s) => only(s, () => d.contacts),
    getInsights: async (s) => only(s, () => insights),
    getTasks: async (s) => only(s, () => d.tasks),
    getFinanceParams: async (s) => only(s, () => d.finance),
    getPipelineCount: async (s) => only(s, () => d.flows.length),
    getSourcesBase: async (s) => only(s, () => structuredClone(sources)),
    getGoalBase: async (s) => only(s, () => d.goal),
    getAdBudget: async (s) => only(s, () => d.adBudget),
    // Mode demo tidak punya akun iklan: status dan reach harian tidak tersedia (pemanggil jatuh ke skenario demo).
    getMetaStatus: async (s) => only(s, () => null),
    getPeriodMetrics: async (s) => only(s, () => null),
  };
}
