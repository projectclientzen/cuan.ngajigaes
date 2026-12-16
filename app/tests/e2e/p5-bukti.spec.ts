import fs from "node:fs/promises";
import path from "node:path";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { fontsReady, loginAs } from "./helpers";

// Bukti visual P5 (data sintetis, APP_MODE=demo). Hasil ke bukti/P5/ pada 1440x1120 dan 390x844.
test.describe.configure({ mode: "serial" });
test.setTimeout(120_000);

const DIR = path.resolve(__dirname, "../../../bukti/P5");
const SIZES = [
  { s: "1440", width: 1440, height: 1120 },
  { s: "390", width: 390, height: 844 },
];

async function reset(request: APIRequestContext) {
  await request.post("/api/v1/demo/crm", { data: { action: "reset_clock" } });
}
async function shot(page: Page, name: string, prepare: (p: Page) => Promise<void>) {
  await fs.mkdir(DIR, { recursive: true });
  for (const u of SIZES) {
    await page.setViewportSize({ width: u.width, height: u.height });
    await prepare(page);
    await fontsReady(page);
    await page.screenshot({ path: path.join(DIR, `${name}-${u.s}.png`), fullPage: true });
  }
}

test.describe("Bukti P5", () => {
  let pid = "";
  test.beforeEach(async ({ page }) => {
    await loginAs(page, "Pemilik");
    await reset(page.request);
    const l = (await (await page.request.get("/api/v1/pipelines")).json()) as { pipelines: { id: string; name: string }[] };
    pid = l.pipelines.find((p) => p.name === "Pengingat pembayaran")!.id;
  });

  test("kontak, detail dan tugas", async ({ page }) => {
    await shot(page, "kontak", async (p) => {
      await p.goto("/kontak");
      await expect(p.getByText("1–10 dari 480")).toBeVisible();
    });
    const c = (await (await page.request.get("/api/v1/contacts?q=NG15795&limit=1")).json()) as { items: { id: string }[] };
    await shot(page, "detail-kontak", async (p) => {
      await p.goto(`/kontak/${c.items[0]!.id}`);
      await expect(p.getByRole("heading", { name: "Izin komunikasi" })).toBeVisible();
    });
    await shot(page, "tugas", async (p) => {
      await p.goto("/tugas?scope=all");
      await expect(p.getByRole("heading", { name: "Tugas CS", level: 1 })).toBeVisible();
      await p.waitForTimeout(500);
    });
  });

  test("STOP: izin dicabut dan alur dibatalkan", async ({ page }) => {
    const mon = (await (await page.request.get(`/api/v1/pipelines/${pid}/monitor`)).json()) as { steps: Record<string, { waiting: number }> };
    const step = Object.entries(mon.steps).find(([, v]) => v.waiting > 0)![0];
    const part = (await (await page.request.get(`/api/v1/pipelines/${pid}/monitor?step=${step}&limit=10`)).json()) as { participants: { contact_id: string; state: string }[] };
    const cid = part.participants.find((p) => p.state === "waiting")!.contact_id;
    await page.setViewportSize({ width: 1440, height: 1120 });
    await page.goto(`/kontak/${cid}`);
    await page.getByRole("button", { name: "Hentikan pesan" }).click();
    await page.getByRole("dialog", { name: "Hentikan pesan" }).getByLabel("Alasan").fill("Pelanggan membalas STOP");
    await page.getByRole("dialog", { name: "Hentikan pesan" }).getByRole("button", { name: "Hentikan pesan" }).click();
    await expect(page.getByText("Pesan dihentikan. Izin promosi dicabut.")).toBeVisible();
    await shot(page, "izin-dicabut", async (p) => {
      await p.goto(`/kontak/${cid}`);
      await expect(p.getByRole("button", { name: "Pesan sudah dihentikan" })).toBeDisabled();
    });
  });

  test("pipeline: daftar, editor (draf), simulasi, Pantau", async ({ page }) => {
    await shot(page, "pipeline-daftar", async (p) => {
      await p.goto("/pipeline");
      await expect(p.getByRole("region", { name: "Cross-sell produk" })).toBeVisible();
    });
    await page.request.post(`/api/v1/pipelines/${pid}/new-draft`, { data: {} });
    await shot(page, "editor", async (p) => {
      await p.goto(`/pipeline/${pid}/editor`);
      await expect(p.getByText("Draf v2")).toBeVisible();
      await p.getByRole("button", { name: /Jeda: Tunggu 60 menit/ }).click();
      await p.waitForTimeout(400);
    });
    await shot(page, "simulasi", async (p) => {
      await p.goto(`/pipeline/${pid}/editor`);
      await p.getByRole("button", { name: "Simulasikan" }).click();
      const dlg = p.getByRole("dialog", { name: "Hasil simulasi" });
      await dlg.getByLabel("Skenario").selectOption({ label: "Lunas sebelum timer" });
      await dlg.getByRole("button", { name: "Jalankan simulasi" }).click();
      await expect(dlg.getByText(/0 panggilan keluar/)).toBeVisible();
    });
    await shot(page, "pantau", async (p) => {
      await p.goto(`/pipeline/${pid}/pantau?version=1&step=tunggu`);
      await expect(p.getByText(/Menunggu jeda selesai/).first()).toBeVisible();
    });
  });
});
