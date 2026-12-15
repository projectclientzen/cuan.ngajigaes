import type { Role } from "@/domain/permissions";
import { demoUserByRole } from "@/demo/users";

type G = { __testSession?: Record<string, unknown> };

/** Atur sesi tiruan untuk handler; null = tanpa sesi. Dipakai bersama vi.mock("@/server/session"). */
export function actAs(role: Role | null): void {
  (globalThis as G).__testSession = role ? { userId: demoUserByRole(role).id, role, storeId: "demo", simulation: true } : {};
}
export const currentTestSession = () => (globalThis as G).__testSession ?? {};

export const url = (path: string) => `http://localhost/api/v1${path}`;
export const get = (path: string) => new Request(url(path));
export const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  new Request(url(path), { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
export const params = (id: string) => ({ params: Promise.resolve({ id }) });
