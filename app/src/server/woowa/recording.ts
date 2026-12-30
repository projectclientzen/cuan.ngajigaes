// Adaptor tiruan: merekam permintaan, tanpa jaringan. Hasilnya dapat diskrip untuk menguji penolakan, timeout dan
// pemeriksaan status. Dipakai oleh demo, tes dan APP_MODE=test.
import { randomUUID } from "node:crypto";
import type { EvidenceKind } from "@/domain/woowa/types";
import type { LookupResult, SendRequest, SendResult, WoowaTransport } from "./transport";

export type Script = "accept" | "reject_temporary" | "reject_permanent" | "timeout_received" | "timeout_lost";

export interface RecordedSend {
  at: Date;
  request: SendRequest;
  result: SendResult["kind"];
}

interface ProviderRow {
  providerRef: string;
  state: EvidenceKind;
  request: SendRequest;
}

export class RecordingTransport implements WoowaTransport {
  readonly name = "recording";
  readonly authoritativeLookup: boolean;
  /** Setiap panggilan send, termasuk yang ditolak atau timeout. Tes membuktikan tidak ada pengiriman ganda lewat ini. */
  readonly sends: RecordedSend[] = [];
  /** Apa yang "dilihat" penyedia tiruan, berdasarkan kunci idempotensi. */
  readonly provider = new Map<string, ProviderRow>();
  lookups = 0;
  isReady = true;
  lookupFails = false;
  private script: (req: SendRequest, n: number) => Script;
  private seq = 0;
  private keepLog: boolean;

  constructor(opts: { script?: Script | ((req: SendRequest, n: number) => Script); authoritativeLookup?: boolean; keepLog?: boolean } = {}) {
    this.keepLog = opts.keepLog ?? true;
    const s = opts.script ?? "accept";
    this.script = typeof s === "function" ? s : () => s;
    this.authoritativeLookup = opts.authoritativeLookup ?? true;
  }

  setScript(s: Script | ((req: SendRequest, n: number) => Script)): void {
    this.script = typeof s === "function" ? s : () => s;
  }

  ready(): boolean {
    return this.isReady;
  }

  async send(req: SendRequest): Promise<SendResult> {
    const n = this.sends.length + 1;
    const action = this.script(req, n);
    const record = (result: SendResult["kind"]) => {
      if (this.keepLog) this.sends.push({ at: new Date(), request: req, result });
    };
    const receive = (): string => {
      const providerRef = `rec-${++this.seq}-${randomUUID().slice(0, 8)}`;
      if (this.keepLog) this.provider.set(req.idempotencyKey, { providerRef, state: "accepted", request: req });
      return providerRef;
    };
    switch (action) {
      case "accept": {
        record("accepted");
        return { kind: "accepted", providerRef: receive() };
      }
      case "reject_temporary":
        record("rejected");
        return { kind: "rejected", retryable: true, code: "TEMPORARY" };
      case "reject_permanent":
        record("rejected");
        return { kind: "rejected", retryable: false, code: "PERMANENT" };
      case "timeout_received":
        receive();
        record("timeout");
        return { kind: "timeout" };
      case "timeout_lost":
        record("timeout");
        return { kind: "timeout" };
    }
  }

  async lookup(key: string): Promise<LookupResult> {
    this.lookups++;
    if (this.lookupFails) return { kind: "error" };
    const row = this.provider.get(key);
    if (!row) return { kind: "not_found" };
    return { kind: "found", state: row.state, providerRef: row.providerRef, evidenceKey: `lookup:${row.providerRef}:${row.state}` };
  }

  /** Simulasikan callback penyedia (dibawa ke recordProviderEvent oleh pemanggil). Mengubah keadaan "terlihat" penyedia. */
  progress(key: string, state: EvidenceKind): { providerRef: string; eventKey: string } | null {
    const row = this.provider.get(key);
    if (!row) return null;
    row.state = state;
    return { providerRef: row.providerRef, eventKey: `cb:${row.providerRef}:${state}` };
  }

  /** Kosongkan catatan permintaan dan keadaan penyedia, tetapi pertahankan skrip hasil dan sakelar. */
  clearLog(): void {
    this.sends.length = 0;
    this.provider.clear();
    this.lookups = 0;
  }

  reset(): void {
    this.sends.length = 0;
    this.provider.clear();
    this.lookups = 0;
    this.isReady = true;
    this.lookupFails = false;
    this.script = () => "accept";
  }
}
