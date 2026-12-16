import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { loginAs } from "./helpers";

// P5 CRM dan pipeline di APP_MODE=demo (in-memory, tanpa PostgreSQL). Tidak ada pesan keluar.
test.describe.configure({ mode: "serial" });
test.setTimeout(90_000);

async function reset(request: APIRequestContext) {
  const r = await request.post("/api/v1/demo/crm", { data: { action: "reset_clock" } });
  expect(r.ok()).toBe(true);
}

interface PL { pipelines: { id: string; name: string; status: string; participants: { running: number; done: number } }[] }
async function pipelineId(request: APIRequestContext, name: string): Promise<string> {
  const l = (await (await request.get("/api/v1/pipelines")).json()) as PL;
  return l.pipelines.find((p) => p.name === name)!.id;
}

test.describe("Kontak dan tugas", () => {
  test.beforeEach(async ({ page }) => {
    await loginAs(page, "Pemilik");
    await reset(page.request);
  });

  test("daftar 480 kontak, filter izin, pencarian dan detail dengan kepemilikan lewat bundel (U07)", async ({ page }) => {
    await page.goto("/kontak");
    await expect(page.getByRole("heading", { name: "Kontak", level: 1 })).toBeVisible();
    await expect(page.getByText("1–10 dari 480")).toBeVisible();
    await page.getByRole("tab", { name: "Nonaktif" }).click();
    await expect(page).toHaveURL(/tab=inactive/);
    await expect(page.getByText(/1–10 dari \d+/)).toBeVisible();
    await page.getByRole("tab", { name: "Semua" }).click();
    await page.getByRole("searchbox", { name: /Cari nama atau ID order/ }).fill("NG15795");
    await page.keyboard.press("Enter");
    await expect(page.getByText("1–1 dari 1")).toBeVisible();

    // kontak pemilik kelas: memiliki "Istri Prioritas Allah" lewat bundel "Ngaji Pernikahan"
    let target: string | null = null;
    for (let cursor = 0; cursor < 480 && !target; cursor += 100) {
      const list = (await (await page.request.get(`/api/v1/contacts?limit=100&cursor=${cursor}`)).json()) as { items: { id: string }[] };
      for (const c of list.items) {
        const d = (await (await page.request.get(`/api/v1/contacts/${c.id}`)).json()) as { ownership: { via_bundle: unknown }[] };
        if (d.ownership.some((o) => o.via_bundle)) {
          target = c.id;
          break;
        }
      }
    }
    expect(target).not.toBeNull();
    await page.goto(`/kontak/${target}`);
    await expect(page.getByText(/Lewat bundel Ngaji Pernikahan/)).toBeVisible();
    await expect(page.getByText("Istri Prioritas Allah").first()).toBeVisible();
    await expect(page.getByRole("heading", { name: "Izin komunikasi" })).toBeVisible();
  });

  test("STOP: server mengonfirmasi, izin dicabut, alur dibatalkan dengan alasan yang dapat ditelusuri (U21)", async ({ page }) => {
    const pid = await pipelineId(page.request, "Pengingat pembayaran");
    const mon = (await (await page.request.get(`/api/v1/pipelines/${pid}/monitor`)).json()) as { steps: Record<string, { waiting: number }> };
    const step = Object.entries(mon.steps).find(([, v]) => v.waiting > 0)![0];
    const part = (await (await page.request.get(`/api/v1/pipelines/${pid}/monitor?step=${step}&limit=10`)).json()) as { participants: { contact_id: string; state: string }[] };
    const cid = part.participants.find((p) => p.state === "waiting")!.contact_id;
    const before = (await (await page.request.get(`/api/v1/contacts/${cid}`)).json()) as { consent: { marketing: string } };

    await page.goto(`/kontak/${cid}`);
    if (before.consent.marketing === "revoked") test.skip(true, "kontak sudah dicabut pada data sintetis");
    await page.getByRole("button", { name: "Hentikan pesan" }).click();
    const dlg = page.getByRole("dialog", { name: "Hentikan pesan" });
    await expect(dlg.getByRole("button", { name: "Hentikan pesan" })).toBeDisabled();
    await dlg.getByLabel("Alasan").fill("Pelanggan membalas STOP");
    await dlg.getByRole("button", { name: "Hentikan pesan" }).click();
    await expect(page.getByText("Pesan dihentikan. Izin promosi dicabut.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Pesan sudah dihentikan" })).toBeDisabled();
    await expect(page.getByText(/Kontak meminta berhenti \(STOP\)/).first()).toBeVisible();
    await expect(page.getByText("Pesan dihentikan atas permintaan").first()).toBeVisible();
  });

  test("tag ditambah dan dihapus; tugas selesai; penugasan massal menampilkan hasil", async ({ page }) => {
    await page.goto("/kontak");
    await page.getByRole("link", { name: /Aisyah Amalia/ }).first().click();
    await page.getByLabel("Tag baru").fill("vip");
    await page.getByRole("button", { name: "Tambah", exact: true }).click();
    await expect(page.getByLabel("Tag kontak").getByText("vip")).toBeVisible();
    await page.getByRole("button", { name: "Hapus tag vip" }).click();
    await expect(page.getByLabel("Tag kontak").getByText("vip")).toHaveCount(0);

    await page.goto("/tugas?scope=all");
    await expect(page.getByRole("heading", { name: "Tugas CS", level: 1 })).toBeVisible();
    const resp = page.waitForResponse((r) => r.url().includes("filter=unassigned") && r.ok());
    await page.getByRole("tab", { name: "Belum ditugaskan" }).click();
    await resp;
    await expect(page).toHaveURL(/filter=unassigned/);
    const boxes = page.getByRole("checkbox", { name: /Pilih tugas/ });
    await expect.poll(() => boxes.count()).toBeGreaterThan(0);
    await page.waitForTimeout(300);
    const n = await boxes.count();
    expect(n).toBeGreaterThan(0);
    for (let i = 0; i < n; i++) await boxes.nth(i).check();
    await page.getByLabel("PIC baru").selectOption({ label: "Nisa" });
    await page.getByRole("button", { name: new RegExp(`Tetapkan PIC \\(${n}\\)`) }).click();
    await expect(page.getByText(`${n} dari ${n} tugas diperbarui.`)).toBeVisible();
    await page.getByRole("tab", { name: "Terlambat" }).click();
    await expect(page.getByText(/terlambat\)/).first()).toBeVisible();
  });

  test("pengamat dan peran tanpa izin ditolak; marketing hanya melihat nama tersamarkan", async ({ page }) => {
    await loginAs(page, "Pengamat");
    await page.goto("/kontak");
    await expect(page.getByRole("heading", { name: "Akses dibatasi" })).toBeVisible();
    expect((await page.request.get("/api/v1/contacts")).status()).toBe(403);
    expect((await page.request.get("/api/v1/pipelines")).status()).toBe(403);
    await loginAs(page, "Marketing");
    await page.goto("/kontak");
    await expect(page.getByRole("link", { name: /\*/ }).first()).toBeVisible();
    expect((await page.request.post("/api/v1/pipelines/x/activate", { data: {} })).status()).toBe(403);
    await loginAs(page, "Customer Service");
    expect((await page.request.post("/api/v1/pipelines/x/activate", { data: {} })).status()).toBe(403);
  });
});

test.describe("Pipeline: editor, simulasi, aktivasi dan Pantau", () => {
  let pid = "";
  test.beforeEach(async ({ page }) => {
    await loginAs(page, "Pemilik");
    await reset(page.request);
    pid = await pipelineId(page.request, "Pengingat pembayaran");
  });

  test("daftar: empat alur, satu aktif dengan peserta; buat kanvas kosong", async ({ page }) => {
    await page.goto("/pipeline");
    await expect(page.getByRole("heading", { name: "Pipeline CRM", level: 1 })).toBeVisible();
    for (const n of ["Pengingat pembayaran", "Checkout terhenti", "Upsell paket", "Cross-sell produk"]) await expect(page.getByRole("region", { name: n })).toBeVisible();
    await expect(page.getByRole("region", { name: "Pengingat pembayaran" }).getByText("Aktif", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Buat alur" }).click();
    const dlg = page.getByRole("dialog", { name: "Buat alur" });
    await dlg.getByLabel("Nama alur").fill("Alur uji kosong");
    await dlg.getByRole("button", { name: "Buat draf" }).click();
    await expect(page).toHaveURL(/\/editor$/);
    await expect(page.getByText("1 blok")).toBeVisible();
  });

  test("F09/U18: susun lewat daftar dan keyboard, tanpa seret; simpan, buka ulang; perbaiki kesalahan", async ({ page }) => {
    await page.goto(`/pipeline/${pid}/editor`);
    await expect(page.getByText(/Versi aktif v1 terkunci/)).toBeVisible();
    await page.getByRole("button", { name: /Buat draf v2/ }).click();
    await expect(page.getByText("Draf v2")).toBeVisible();

    // pilih blok jeda dari navigator, ubah timer 60 -> 90
    await page.getByRole("region", { name: "Daftar blok" }).getByRole("button", { name: /Tunggu 60 menit/ }).click();
    const props = page.getByRole("complementary", { name: "Properti blok" });
    await props.getByLabel("Nilai", { exact: true }).fill("90");
    await expect(page.getByRole("button", { name: /Jeda: Tunggu 90 menit/ })).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: /Tersimpan/ })).toBeVisible({ timeout: 8000 });

    // putus cabang "Tidak pasti" lewat pilihan tujuan -> masalah muncul dan blok bertanda
    await page.getByRole("button", { name: /Kondisi: Belum lunas\?/ }).click();
    await props.getByLabel(/Tujuan “Tidak pasti”/).selectOption("");
    await expect(props.getByText("1 masalah")).toBeVisible();
    await expect(props.getByRole("button", { name: /cabang "Tidak pasti" belum ditangani/ })).toBeVisible();

    // Tinjau versi: aktivasi ditolak selama ada masalah; klik masalah mengarahkan ke blok
    await page.getByRole("button", { name: "Tinjau versi" }).click();
    const rev = page.getByRole("dialog", { name: "Tinjau versi" });
    await expect(rev.getByRole("button", { name: /Aktifkan versi 2/ })).toBeDisabled();
    await expect(rev.getByText(/Tunggu 60 menit: 60 menit → 90 menit|60 menit → 90 menit/)).toBeVisible();
    await rev.getByRole("button", { name: /cabang "Tidak pasti" belum ditangani/ }).click();
    await expect(page.getByRole("button", { name: /Kondisi: Belum lunas\?/ })).toBeFocused();

    // perbaiki: sambungkan kembali ke tugas CS
    await props.getByLabel(/Tujuan “Tidak pasti”/).selectOption({ label: "Periksa status" });
    await expect(props.getByText("0 masalah")).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: /Tersimpan/ })).toBeVisible({ timeout: 8000 });

    // tambah blok lewat menu (keyboard) lalu sisipkan: blok baru terpilih dan tersambung otomatis
    await page.getByRole("button", { name: "Tambah blok" }).click();
    await page.getByRole("menuitem", { name: /Tag/ }).click();
    await expect(props.getByRole("textbox", { name: /^Tag/ })).toBeVisible();

    // buka ulang: posisi, timer dan sambungan tersimpan di server
    await expect(page.getByRole("status").filter({ hasText: /Tersimpan/ })).toBeVisible({ timeout: 8000 });
    await page.reload();
    await expect(page.getByText("Draf v2")).toBeVisible();
    await expect(page.getByRole("button", { name: /Jeda: Tunggu 90 menit/ })).toBeVisible();
    await expect(page.getByText("11 blok")).toBeVisible();
    await page.getByRole("button", { name: /Kondisi: Belum lunas\?/ }).click();
    await expect(page.getByRole("complementary", { name: "Properti blok" }).getByLabel(/Tujuan “Tidak pasti”/)).toHaveValue("tugas_cs");
  });

  test("F10: simulasi lunas sebelum timer dan STOP; jalur disorot dan tidak ada pesan keluar", async ({ page }) => {
    const external: string[] = [];
    page.on("request", (r) => {
      const u = new URL(r.url());
      if (!["127.0.0.1", "localhost"].includes(u.hostname) && u.protocol.startsWith("http")) external.push(r.url());
    });
    await page.goto(`/pipeline/${pid}/editor`);
    await page.getByRole("button", { name: "Simulasikan" }).click();
    const dlg = page.getByRole("dialog", { name: "Hasil simulasi" });
    await dlg.getByLabel("Skenario").selectOption({ label: "Lunas sebelum timer" });
    await dlg.getByRole("button", { name: "Jalankan simulasi" }).click();
    await expect(dlg.getByText(/0 panggilan keluar/)).toBeVisible();
    await expect(dlg.getByText(/diakhiri lebih awal/)).toBeVisible();
    await expect(dlg.getByText("Tidak ada pesan yang akan keluar pada skenario ini.")).toBeVisible();
    await dlg.getByRole("button", { name: "Lihat jalur" }).click();
    await expect(page.getByText(/Jalur hijau menunjukkan hasil simulasi terakhir/)).toBeVisible();
    await expect(page.getByRole("button", { name: /Akhir: Sudah lunas/ })).toHaveClass(/on/);

    await page.getByRole("button", { name: "Simulasikan" }).click();
    await dlg.getByLabel("Skenario").selectOption({ label: "STOP saat menunggu" });
    await dlg.getByRole("button", { name: "Jalankan simulasi" }).click();
    await expect(dlg.getByText(/Kontak meminta berhenti/).first()).toBeVisible();
    await dlg.getByLabel("Skenario").selectOption({ label: "Belum lunas, izin aktif" });
    await dlg.getByRole("button", { name: "Jalankan simulasi" }).click();
    await expect(dlg.getByText(/Pratinjau pesan \(tidak dikirim\)/)).toBeVisible();
    expect(external).toEqual([]);
  });

  test("F11/U20: aktivasi v2 (60 -> 90 menit), peserta lama tetap v1, konflik 409 tidak menimpa draf", async ({ page }) => {
    // peserta lama pada v1 sebelum aktivasi
    const m1 = (await (await page.request.get(`/api/v1/pipelines/${pid}/monitor`)).json()) as { versions: { version: number; participants: { running: number } }[] };
    const waitingV1 = m1.versions.find((v) => v.version === 1)!.participants.running;
    expect(waitingV1).toBeGreaterThan(0);

    await page.request.post(`/api/v1/pipelines/${pid}/new-draft`, { data: {} });
    const d = (await (await page.request.get(`/api/v1/pipelines/${pid}`)).json()) as { draft: { revision: number; definition: { steps: { step_key: string; config: Record<string, unknown>; label: string }[]; edges: unknown[] } } };
    const steps = d.draft.definition.steps.map((s) => (s.step_key === "tunggu" ? { ...s, label: "Tunggu 90 menit", config: { ...s.config, amount: 90 } } : s));
    const save = await page.request.put(`/api/v1/pipelines/${pid}/draft`, { data: { revision: d.draft.revision, steps, edges: d.draft.definition.edges } });
    expect(save.ok()).toBe(true);

    // dua penyunting: editor di browser memuat revisi N+1; penyunting lain menyimpan lebih dulu
    await page.goto(`/pipeline/${pid}/editor`);
    await expect(page.getByText("Draf v2")).toBeVisible();
    const other = steps.map((s) => (s.step_key === "selesai" ? { ...s, label: "Selesai (dari penyunting lain)" } : s));
    expect((await page.request.put(`/api/v1/pipelines/${pid}/draft`, { data: { revision: d.draft.revision + 1, steps: other, edges: d.draft.definition.edges } })).ok()).toBe(true);
    await page.getByRole("region", { name: "Daftar blok" }).getByRole("button", { name: "Selesai Akhir" }).first().click();
    await page.getByRole("complementary", { name: "Properti blok" }).getByLabel("Nama blok").fill("Selesai (lokal)");
    const conflict = page.getByRole("dialog", { name: "Draf diubah di tempat lain" });
    await expect(conflict).toBeVisible({ timeout: 8000 });
    // draf di server tidak tertimpa
    const mid = (await (await page.request.get(`/api/v1/pipelines/${pid}`)).json()) as { draft: { definition: { steps: { label: string; step_key: string }[] } } };
    expect(mid.draft.definition.steps.find((s) => s.step_key === "selesai")!.label).toBe("Selesai (dari penyunting lain)");
    await conflict.getByRole("button", { name: "Muat versi terbaru" }).click();
    await expect(page.getByRole("button", { name: /Akhir: Selesai \(dari penyunting lain\)/ })).toBeVisible();

    // tinjau dan aktifkan
    await page.getByRole("button", { name: "Tinjau versi" }).click();
    const rev = page.getByRole("dialog", { name: "Tinjau versi" });
    await expect(rev.getByText(/60 menit → 90 menit/)).toBeVisible();
    await rev.getByRole("button", { name: "Aktifkan versi 2" }).click();
    await expect(page.getByText(/Versi 2 diaktifkan/)).toBeVisible();

    // Pantau: v2 aktif, v1 lama dengan peserta yang tetap menunggu 60 menit
    await page.goto(`/pipeline/${pid}/pantau`);
    await expect(page.getByText("Versi 2 (aktif)")).toBeVisible();
    await expect(page.getByText(/Peserta yang sudah berjalan tetap mengikuti versi asalnya/)).toBeVisible();
    await page.getByLabel("Pilih versi").selectOption("1");
    await expect(page.getByText("Versi 1 (lama)")).toBeVisible();
    await expect(page.getByRole("button", { name: /Jeda: Tunggu 60 menit/ })).toBeVisible();
    await page.getByRole("button", { name: /Jeda: Tunggu 60 menit/ }).click();
    await expect(page.getByText(/Menunggu jeda selesai/).first()).toBeVisible();
    await page.getByLabel("Pilih versi").selectOption("2");
    await expect(page.getByRole("button", { name: /Jeda: Tunggu 90 menit/ })).toBeVisible();

    // jam virtual maju: peserta v1 mencapai 60 menit; peserta baru mengikuti v2. Tidak ada pesan keluar.
    const adv = await page.request.post("/api/v1/demo/crm", { data: { action: "advance", minutes: 240 } });
    expect(adv.ok()).toBe(true);
    const after = (await (await page.request.get(`/api/v1/pipelines/${pid}/monitor?version=2`)).json()) as { versions: { version: number; participants: { running: number; done: number } }[] };
    const v1 = after.versions.find((v) => v.version === 1)!;
    const v2 = after.versions.find((v) => v.version === 2)!;
    expect(v1.participants.running).toBe(0);
    expect(v2.participants.done + v2.participants.running).toBeGreaterThan(0);
  });

  test("jeda, lanjut: Pantau menjelaskan alasan menunggu; batalkan sisa pekerjaan meminta alasan", async ({ page }) => {
    await page.goto(`/pipeline/${pid}/pantau`);
    await page.getByRole("button", { name: "Jeda", exact: true }).click();
    const dlg = page.getByRole("dialog", { name: "Jeda alur" });
    await dlg.getByLabel("Alasan").fill("Periksa naskah");
    await dlg.getByRole("button", { name: "Jeda alur" }).click();
    await expect(page.getByText(/Alur dijeda/).first()).toBeVisible();
    await page.getByRole("button", { name: /Jeda: Tunggu 60 menit/ }).click();
    await expect(page.getByText(/Alur sedang dijeda/).first()).toBeVisible();
    await page.getByRole("button", { name: "Lanjutkan" }).click();
    await page.getByRole("dialog", { name: "Lanjutkan alur" }).getByRole("button", { name: "Lanjutkan" }).click();
    await expect(page.getByText("Alur dilanjutkan")).toBeVisible();
    await page.getByRole("button", { name: "Batalkan sisa" }).click();
    const cancel = page.getByRole("dialog", { name: "Batalkan sisa pekerjaan" });
    await expect(cancel.getByRole("button", { name: "Batalkan sisa pekerjaan" })).toBeDisabled();
  });
});

test.describe("Responsif", () => {
  for (const width of [320, 390, 768]) {
    test(`tanpa scroll horizontal pada ${width}px`, async ({ page }) => {
      await loginAs(page, "Pemilik");
      await reset(page.request);
      await page.setViewportSize({ width, height: 844 });
      const pid = await pipelineId(page.request, "Pengingat pembayaran");
      for (const path of ["/kontak", "/tugas", "/pipeline", `/pipeline/${pid}/editor`, `/pipeline/${pid}/pantau`]) {
        await page.goto(path);
        await page.waitForTimeout(500);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(overflow, `${path} @${width}`).toBeLessThanOrEqual(0);
      }
    });
  }
});

