import raw from "@/demo/demo.json";
import { DEMO_NOW_ISO } from "@/domain/clock";
import type { SourceKey, SourceStatus } from "@/types/api";
import type { RawAd, RawContact, RawFinanceParams, RawInsight, RawOrder, RawProduct, RawTask, Repository } from "./types";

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

export function createDemoRepository(): Repository {
  const sources: Record<SourceKey, SourceStatus> = {
    scalev: { status: "live", last_success_at: at(d.sources.Scalev ?? "23.59") },
    meta: { status: "live", last_success_at: at(d.sources["Meta Ads"] ?? "23.30") },
    woowa: { status: "connected", last_success_at: at(d.sources.WooWa ?? "23.58") },
  };
  return {
    getProducts: async () => d.products,
    getAds: async () => d.ads,
    getOrders: async () => d.orders,
    getContacts: async () => d.contacts,
    getInsights: async () => d.insights,
    getTasks: async () => d.tasks,
    getFinanceParams: async () => d.finance,
    getPipelineCount: async () => d.flows.length,
    getSourcesBase: async () => structuredClone(sources),
    getGoalBase: async () => d.goal,
    getAdBudget: async () => d.adBudget,
  };
}
