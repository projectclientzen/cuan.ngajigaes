import { permissionsOf } from "@/domain/permissions";
import { demoClock, systemClock, type Clock } from "@/domain/clock";
import { toWibIso } from "@/domain/metrics";
import type { EffectiveFilters, Envelope, SourceKey, SourceStatus } from "@/types/api";
import type { AuthContext } from "./auth";
import { demoState, revisionLabel, type DemoState } from "./demo-state";
import { getEnv } from "./env";
import { getRepository } from "./repo";
import type { RawAd, RawContact, RawFinanceParams, RawInsight, RawOrder, RawProduct, RawTask } from "./repo/types";

export interface Dataset {
  products: readonly RawProduct[];
  ads: readonly RawAd[];
  orders: readonly RawOrder[];
  contacts: readonly RawContact[];
  insights: readonly RawInsight[];
  tasks: readonly RawTask[];
  finance: RawFinanceParams;
  sourcesBase: Record<SourceKey, SourceStatus>;
  productById: Map<number, RawProduct>;
  adById: Map<number, RawAd>;
  contactById: Map<number, RawContact>;
}

export async function loadDataset(storeId: string): Promise<Dataset> {
  const r = getRepository();
  const [products, ads, orders, contacts, insights, tasks, finance, sourcesBase] = await Promise.all([
    r.getProducts(storeId),
    r.getAds(storeId),
    r.getOrders(storeId),
    r.getContacts(storeId),
    r.getInsights(storeId),
    r.getTasks(storeId),
    r.getFinanceParams(storeId),
    r.getSourcesBase(storeId),
  ]);
  return {
    products,
    ads,
    orders,
    contacts,
    insights,
    tasks,
    finance,
    sourcesBase,
    productById: new Map(products.map((p) => [p.id, p])),
    adById: new Map(ads.map((a) => [a.id, a])),
    contactById: new Map(contacts.map((c) => [c.id, c])),
  };
}

export const getClock = (): Clock => (getEnv().mode === "live" ? systemClock : demoClock);

export const META_STALE_AT = "2026-12-15T21:30:00+07:00";

/** Skenario Meta tertunda: waktu sukses mundur ke 21.30 dan status stale. */
export function sourcesWithScenario(base: Record<SourceKey, SourceStatus>, metaStale: boolean): Record<SourceKey, SourceStatus> {
  const s = structuredClone(base);
  if (metaStale) s.meta = { status: "stale", last_success_at: META_STALE_AT };
  return s;
}

export const DEFAULT_FILTERS = { from: "2026-12-01", to: "2026-12-15" } as const;

export function buildEnvelope(ctx: AuthContext, ds: Dataset, st: DemoState, filters: EffectiveFilters): Envelope {
  return {
    revision: revisionLabel(st),
    simulation: getEnv().simulation,
    as_of: toWibIso(getClock().now()),
    scope: { store_id: ctx.storeId, timezone: "Asia/Jakarta", currency: "IDR" },
    filters,
    sources: sourcesWithScenario(ds.sourcesBase, st.metaStale),
    permissions: permissionsOf(ctx.role),
  };
}

/** Muat dataset dan state sekaligus. */
export async function loadContext(storeId: string): Promise<{ ds: Dataset; st: DemoState }> {
  const [ds, st] = await Promise.all([loadDataset(storeId), demoState()]);
  return { ds, st };
}
