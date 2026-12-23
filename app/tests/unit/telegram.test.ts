// Adaptor Telegram (Bot API sendMessage) dan coba-ulang alarm yang gagal kirim. fetch tiruan: tidak ada jaringan nyata.
import { afterEach, describe, expect, it, vi } from "vitest";
import { PROPOSED_ALERT_CONFIG, type AlertCandidate } from "../../src/domain/alerts";
import { runCycle } from "../../src/server/alerts/service";
import { memoryAlertStore, resetMemoryAlerts } from "../../src/server/alerts/store";
import { TelegramNotifier } from "../../src/server/alerts/telegram";

const TOKEN = "123456789:AAHfiktif_token-uji-000000000000000";
const CHAT = "-1001234567890";
const REFS = { token_ref: "env:UJI_TG_TOKEN", recipient_ref: "env:UJI_TG_CHAT" };
const ENV = { UJI_TG_TOKEN: TOKEN, UJI_TG_CHAT: CHAT, UJI_SESSION: "s".repeat(48) };
const ACTION = { kind: "fire", suppressed: false, key: "meta:x", area: "meta", severity: "critical", title: "Meta terlambat atau akses gagal", detail: "laporan lengkap terakhir 95 mnt lalu (batas 60)" } as const;
const ok = () => new Response(JSON.stringify({ ok: true }), { status: 200 });
const spy = (impl: () => Promise<Response> = async () => ok()) => vi.spyOn(globalThis, "fetch").mockImplementation(impl);
const failure = async (p: Promise<unknown>): Promise<string> => p.then(() => "tidak melempar", (e: unknown) => `${(e as Error).message}\n${(e as Error).stack}\n${String((e as { cause?: unknown }).cause ?? "")}`);

afterEach(() => vi.restoreAllMocks());

describe("adaptor Telegram", () => {
  it("POST JSON ke api.telegram.org/sendMessage, redirect ditolak, ada batas waktu", async () => {
    const f = spy();
    await new TelegramNotifier(REFS, ENV).send(ACTION);
    expect(f).toHaveBeenCalledTimes(1);
    const [url, init] = f.mock.calls[0]! as [string, RequestInit];
    expect(url).toBe(`https://api.telegram.org/bot${TOKEN}/sendMessage`);
    expect(init.method).toBe("POST");
    expect(init.redirect).toBe("error");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(new Headers(init.headers).get("content-type")).toBe("application/json");
    expect(JSON.parse(String(init.body))).toEqual({ chat_id: CHAT, text: "[NgajiGaes KRITIS] Meta: Meta terlambat atau akses gagal\nlaporan lengkap terakhir 95 mnt lalu (batas 60)" });
  });
  it("siap hanya bila kedua referensi terisi dengan bentuk yang benar; selain itu tidak ada panggilan", async () => {
    const f = spy();
    expect(new TelegramNotifier(REFS, ENV).ready()).toBe(true);
    for (const [refs, env] of [
      [REFS, {}],
      [{ token_ref: null, recipient_ref: null }, ENV],
      // referensi salah arah tidak boleh mengirim rahasia lain ke Telegram
      [{ ...REFS, token_ref: "env:UJI_SESSION" }, ENV],
      [{ ...REFS, recipient_ref: "env:UJI_SESSION" }, ENV],
      [REFS, { ...ENV, UJI_TG_TOKEN: "1:../../x" }],
    ] as const) {
      const n = new TelegramNotifier(refs, env);
      expect(n.ready()).toBe(false);
      await expect(n.send(ACTION)).rejects.toThrow(/belum siap/);
    }
    expect(f).not.toHaveBeenCalled();
  });
  it("galat HTTP, ok:false dan galat jaringan tidak membocorkan token atau chat id", async () => {
    const kasus: [() => Promise<Response>, RegExp][] = [
      [async () => new Response(JSON.stringify({ ok: false, description: `Unauthorized ${TOKEN} ${CHAT}` }), { status: 401 }), /HTTP 401/],
      [async () => new Response(JSON.stringify({ ok: false }), { status: 200 }), /HTTP 200/],
      [async () => { throw new TypeError(`fetch failed https://api.telegram.org/bot${TOKEN}/sendMessage`); }, /tidak dapat dihubungi/],
    ];
    for (const [impl, pattern] of kasus) {
      spy(impl);
      const msg = await failure(new TelegramNotifier(REFS, ENV).send(ACTION));
      expect(msg).toMatch(pattern);
      expect(msg).not.toContain(TOKEN);
      expect(msg).not.toContain(CHAT);
      vi.restoreAllMocks();
    }
  });
});

describe("alarm gagal kirim dicoba lagi", () => {
  const cand: AlertCandidate = { key: "meta:x", area: "meta", severity: "critical", title: "t", detail: "d" };
  it("kegagalan tidak dihitung sebagai sudah diberi tahu; dicoba lagi 15 menit kemudian, bukan tiap putaran atau menunggu jeda ulang", async () => {
    resetMemoryAlerts();
    const store = memoryAlertStore();
    let up = false;
    spy(async () => (up ? ok() : new Response("{}", { status: 500 })));
    const notifier = new TelegramNotifier(REFS, ENV);
    const run = (min: number) => runCycle({ store, notifier, cfg: PROPOSED_ALERT_CONFIG, candidates: [cand], now: new Date(Date.UTC(2026, 11, 23, 3, min)) });
    expect((await run(0)).actions.map((a) => a.delivery)).toEqual(["failed"]);
    expect((await store.loadStates())[0]).toMatchObject({ notifyCount: 0 });
    up = true;
    expect((await run(5)).actions).toEqual([]);
    expect((await run(15)).actions.map((a) => a.delivery)).toEqual(["sent"]);
    expect((await store.loadStates())[0]).toMatchObject({ notifyCount: 1 });
    expect((await run(35)).actions).toEqual([]);
  });
});
