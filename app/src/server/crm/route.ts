import type { Permission } from "@/domain/permissions";
import { requirePermission, type AuthContext } from "@/server/auth";
import { checkMutation } from "@/server/auth-http";
import { handle } from "./common";

type Params = Record<string, string>;

/**
 * Rute CRM seragam: izin diperiksa server (sensitif otomatis menuntut MFA segar), mutasi harus JSON dan satu asal
 * (CSRF), galat bisnis dipetakan ke status HTTP tanpa membocorkan detail internal.
 */
export function crmRoute(perm: Permission, fn: (ctx: AuthContext, req: Request, params: Params) => Promise<unknown>, opts: { mutation?: boolean } = {}) {
  return async (req: Request, ctx?: { params: Promise<Params> }): Promise<Response> => {
    const a = await requirePermission(perm, req);
    if (!a.ok) return a.response;
    if (opts.mutation) {
      const bad = checkMutation(req);
      if (bad) return bad;
    }
    const params = ctx ? await ctx.params : {};
    return handle(() => fn(a.ctx, req, params));
  };
}
