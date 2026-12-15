import { expect, type APIRequestContext, type Page } from "@playwright/test";

export type Role = "Pemilik" | "Marketing" | "Customer Service" | "Keuangan" | "Pengamat";

const ROLE_BUTTON: Record<Role, RegExp> = {
  Pemilik: /Masuk ke simulasi/,
  Marketing: /Marketing/,
  "Customer Service": /Customer Service|^CS$/,
  Keuangan: /Keuangan/,
  Pengamat: /Pengamat/,
};

export const PERIODE_DEFAULT = "1 – 15 Des 2026";
export const URL_OMZET = "/data?status=paid&from=2026-12-01&to=2026-12-15";

/** Masuk lewat halaman /masuk dengan peran tertentu; berakhir di /ringkasan. */
export async function loginAs(page: Page, role: Role = "Pemilik"): Promise<void> {
  await page.context().clearCookies();
  await page.goto("/masuk");
  await page.getByRole("button", { name: ROLE_BUTTON[role] }).first().click();
  await expect(page).toHaveURL(/\/ringkasan/);
}

interface TargetsBody {
  target: { revision: number; goal: string };
}

/** Pulihkan Meta (tidak tertunda) dan target Desember 2026 ke Rp80 juta. Butuh sesi Pemilik pada konteks request. */
export async function restoreDemo(request: APIRequestContext): Promise<void> {
  await request.post("/api/v1/demo/meta-stale", { data: { stale: false } });
  const res = await request.get("/api/v1/targets");
  if (!res.ok()) return;
  const body = (await res.json()) as TargetsBody;
  if (body.target.goal !== "80000000") {
    await request.put("/api/v1/targets/2026-12", {
      data: { goal: "80000000", revision: body.target.revision, reason: "pulihkan data uji" },
    });
  }
}

export async function bukaMenuJikaPonsel(page: Page): Promise<void> {
  const tombol = page.getByRole("button", { name: "Buka menu" });
  if (await tombol.isVisible()) await tombol.click();
}

/** Tunggu font siap sebelum screenshot. */
export async function fontsReady(page: Page): Promise<void> {
  await page.evaluate(() => document.fonts.ready.then(() => true));
}
