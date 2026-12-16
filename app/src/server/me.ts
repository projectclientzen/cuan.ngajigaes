import { permissionsOf, ROLE_LABEL } from "@/domain/permissions";
import { simStoreFor } from "@/demo/users";
import type { MeResponse, SourceKey, SourceStatus } from "@/types/api";
import type { AuthContext } from "./auth";
import { sourcesWithScenario } from "./dataset";
import { demoState } from "./demo-state";
import { getEnv } from "./env";
import { getRepository } from "./repo";

export async function buildMe(ctx: AuthContext): Promise<MeResponse> {
  return {
    user: { id: ctx.user.id, name: ctx.user.name, initials: ctx.user.initials, role: ctx.role, role_label: ROLE_LABEL[ctx.role] },
    role: ctx.role,
    permissions: permissionsOf(ctx.role),
    stores: [{ id: ctx.storeId, name: simStoreFor(getEnv().mode).name }],
    simulation: ctx.simulation,
    nav_counts: { pipeline: await getRepository().getPipelineCount(ctx.storeId) },
  };
}

/** Status sumber untuk kotak Integrasi di sidebar, dengan skenario Meta tertunda (hanya demo/test) diterapkan. */
export async function getShellSources(storeId: string): Promise<Record<SourceKey, SourceStatus>> {
  const base = await getRepository().getSourcesBase(storeId);
  if (getEnv().mode === "live") return base;
  return sourcesWithScenario(base, (await demoState()).metaStale);
}
