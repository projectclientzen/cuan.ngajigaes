// Adaptor nyata WooWa (https://notifapi.com). SATU-SATUNYA berkas di folder ini yang membuka jaringan. Dibuat hanya oleh
// selectTransport (live + kedua flag + WOOWA_API_KEY) atau oleh tes terhadap server tiruan di loopback.
// Kunci ada di body JSON: body permintaan dan respons mentah TIDAK PERNAH dicatat.
import { maskPhone } from "@/domain/woowa/phone";
import type { EvidenceKind } from "@/domain/woowa/types";
import type { AppMode } from "@/server/env";
import { isNotRegistered, parseReport, parseSendResponse, parseStatusResponse } from "./parse";
import { WoowaLockedError, type LookupResult, type SendRequest, type SendResult, type WoowaTransport } from "./transport";

export const NOTIFAPI_BASE_URL = "https://notifapi.com";

/** Galat yang memastikan permintaan tidak pernah sampai ke server, sehingga aman diulang. */
const NOT_SENT_CODES = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT"]);
/** 4xx yang berarti akun/sesi/kuota bermasalah, bukan pesannya: pesan tidak boleh digagalkan permanen. */
const GATE_STATUS = new Set([401, 402, 403, 404, 429]);
const GATE_MS = 15 * 60_000;
const MAX_UNKNOWN_IN_A_ROW = 3;

/** Keadaan bersama per proses (transport dibuat ulang tiap putaran): jeda antar kirim dan pemutus. */
const g = globalThis as { __ngWoowaGate?: { lastSend: number; openUntil: number; unknown: number } };
const gate = () => (g.__ngWoowaGate ??= { lastSend: 0, openUntil: 0, unknown: 0 });

export interface NotifapiOptions {
  key: string;
  mode: AppMode;
  /** Hanya mode test, hanya loopback. Di live alamat tidak bisa diganti. */
  baseUrl?: string;
  timeoutMs?: number;
  /** Ulangan tambahan; lihat `call`. */
  retries?: number;
  retryDelayMs?: number;
  /** Jeda minimum antar kiriman (acak) untuk mengurangi risiko nomor diblokir. */
  gapMs?: () => number;
}

type Reply = { kind: "ok"; body: unknown } | { kind: "client"; status: number } | { kind: "server" } | { kind: "not_sent" } | { kind: "ambiguous" };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class NotifapiTransport implements WoowaTransport {
  readonly name = "notifapi";
  readonly real = true;
  /** WooWa tidak mengenal kunci kita: hasil yang hilang tidak bisa dicari, jadi tidak pernah dikirim ulang otomatis. */
  readonly authoritativeLookup = false;
  readonly #key: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly retries: number;
  private readonly retryDelayMs: number;
  private readonly gapMs: () => number;

  constructor(o: NotifapiOptions) {
    if (o.mode === "demo") throw new WoowaLockedError("Mode demo tidak boleh memakai adaptor nyata.");
    if (o.mode === "test" && !/^http:\/\/127\.0\.0\.1:\d+$/.test(o.baseUrl ?? "")) throw new WoowaLockedError("Mode test hanya boleh memanggil server tiruan di 127.0.0.1.");
    if (o.mode === "live" && o.baseUrl !== undefined) throw new WoowaLockedError("Alamat WooWa di mode live tidak bisa diganti.");
    this.#key = o.key;
    this.baseUrl = o.baseUrl ?? NOTIFAPI_BASE_URL;
    this.timeoutMs = o.timeoutMs ?? 15_000;
    this.retries = o.retries ?? 2;
    this.retryDelayMs = o.retryDelayMs ?? 1000;
    this.gapMs = o.gapMs ?? (o.mode === "live" ? () => 3000 + Math.random() * 5000 : () => 0);
  }

  ready(): boolean {
    return this.#key.length > 0 && Date.now() >= gate().openUntil;
  }

  /** Pemutus: hentikan semua kiriman sementara; antrean ditahan (TRANSPORT_DOWN) alih-alih gagal atau unknown beruntun. */
  private open(why: string): void {
    gate().openUntil = Date.now() + GATE_MS;
    gate().unknown = 0;
    this.log(`pemutus terbuka 15 menit: ${why}`);
  }

  /**
   * Ulangi hanya bila aman: permintaan pasti belum sampai, atau endpoint baca (`readOnly`) kena 5xx/timeout. Kirim pesan yang
   * kena 5xx/timeout mungkin sudah diterima WooWa, jadi TIDAK diulang (PRD 12: jangan kirim ulang buta). 4xx tidak pernah diulang.
   */
  private async call(endpoint: string, body: Record<string, string>, readOnly: boolean): Promise<Reply> {
    for (let attempt = 0; ; attempt++) {
      let r: Reply;
      try {
        const res = await fetch(`${this.baseUrl}/${endpoint}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...body, key: this.#key }),
          // Pengalihan akan membawa kunci ke alamat lain.
          redirect: "error",
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        const text = await res.text();
        if (res.status >= 500) r = { kind: "server" };
        else if (!res.ok) r = { kind: "client", status: res.status };
        else {
          let parsed: unknown = text;
          try {
            parsed = JSON.parse(text);
          } catch {
            // teks biasa: biarkan pengurai memutuskan
          }
          r = { kind: "ok", body: parsed };
        }
      } catch (e) {
        const code = (e as { cause?: { code?: string } }).cause?.code;
        r = code && NOT_SENT_CODES.has(code) ? { kind: "not_sent" } : { kind: "ambiguous" };
      }
      const retry = r.kind === "not_sent" || (readOnly && (r.kind === "server" || r.kind === "ambiguous"));
      if (!retry || attempt >= this.retries) {
        if (r.kind !== "ok") this.log(`${endpoint} ${r.kind}${r.kind === "client" ? ` ${r.status}` : ""}`, body.phone_no);
        return r;
      }
      await sleep(this.retryDelayMs * (attempt + 1));
    }
  }

  private log(what: string, phone?: string): void {
    console.warn(`[woowa] ${what}${phone ? ` ${maskPhone(phone)}` : ""}`);
  }

  async checkNumber(e164: string): Promise<"not_registered" | "unknown"> {
    const r = await this.call("check_number", { phone_no: e164.replace(/\D/g, "") }, true);
    return r.kind === "ok" && isNotRegistered(r.body) ? "not_registered" : "unknown";
  }

  async send(req: SendRequest): Promise<SendResult> {
    // Cek nomor bersifat saran: hanya jawaban "tidak terdaftar" yang jelas menghentikan kiriman.
    if ((await this.checkNumber(req.to)) === "not_registered") return { kind: "rejected", retryable: false, code: "NOT_ON_WHATSAPP" };
    const wait = gate().lastSend + this.gapMs() - Date.now();
    if (wait > 0) await sleep(wait);
    gate().lastSend = Date.now();
    const phone_no = req.to.replace(/\D/g, "");
    const r = await this.call("async_send_message", { phone_no, message: req.text }, false);
    if (r.kind === "client") {
      if (!GATE_STATUS.has(r.status)) return { kind: "rejected", retryable: false, code: `HTTP_${r.status}` };
      this.open(`HTTP ${r.status}, periksa kunci, sesi atau kuota`);
      // Pasti ditolak sebelum diterima: kembalikan ke antrean tanpa menghabiskan jatah percobaan.
      throw new WoowaLockedError(`WooWa menolak dengan HTTP ${r.status}.`);
    }
    if (r.kind === "not_sent") return { kind: "rejected", retryable: true, code: "NETWORK" };
    if (r.kind === "ok") {
      const ok = parseSendResponse(r.body);
      if (ok) {
        gate().unknown = 0;
        return { kind: "accepted", providerRef: ok.msgId };
      }
      this.log("async_send_message respons tidak dikenal, pesan ditahan", phone_no);
    }
    if (++gate().unknown >= MAX_UNKNOWN_IN_A_ROW) this.open("hasil kirim tidak diketahui beruntun");
    // Hasil tidak diketahui: pengendali menandai `unknown` dan menahannya.
    return { kind: "timeout" };
  }

  /** Tanpa msg_id tidak ada yang bisa dicari; pesan tetap `unknown` sampai diperiksa manusia. */
  async lookup(): Promise<LookupResult> {
    return { kind: "error" };
  }

  async status(msgId: string): Promise<EvidenceKind | null> {
    const r = await this.call("status_msg_id", { msg_id: msgId }, true);
    return r.kind === "ok" ? parseStatusResponse(r.body) : null;
  }

  async report(timeChoose: "today" | "yesterday"): Promise<{ msgId: string; kind: EvidenceKind }[]> {
    const r = await this.call("report_json", { time_choose: timeChoose }, true);
    return r.kind === "ok" ? parseReport(r.body) : [];
  }

  /** Kesehatan sesi. Bentuk respons belum diketahui, jadi "ok" hanya berarti panggilan berhasil. */
  async health(): Promise<"ok" | "gagal"> {
    const r = await this.call("qr_status", {}, true);
    return r.kind === "ok" ? "ok" : "gagal";
  }
}
