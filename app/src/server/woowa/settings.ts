// Pengaturan WooWa per toko: jam kirim dan batas pesan layanan (B7) serta daftar nomor uji internal (B9). Hanya pemilik
// dengan MFA segar (settings.write). Yang tidak bisa dilonggarkan: STOP/opt-out dan larangan kirim 21.00-08.00 (domain).
import { z } from "zod";
import { DEFAULT_LIMITS, QUIET } from "@/domain/woowa/dispatch";
import { maskPhone, normalizePhoneId } from "@/domain/woowa/phone";
import { CrmError } from "@/server/crm/common";
import type { Actor, Svc } from "./broadcasts";
import { phoneDestKey } from "./identity";
import type { StorePolicy, WoowaStore } from "./model";

export const policySchema = z.object({
  service: z
    .object({
      end_hour: z.union([z.literal(18), z.literal(21)]),
      skip_daily_limit: z.boolean(),
      max_reminders_per_event: z.number().int().min(1).max(3).nullable(),
    })
    .strict(),
  /** Kosong = daftar tidak diubah (layar hanya menerima nomor tersamarkan). */
  internal_numbers: z.array(z.string().max(30)).max(20).optional(),
});

/** Jejak audit satu nomor: tersamarkan, ditambah potongan kunci HMAC agar bisa dicocokkan dengan kontak bila perlu. */
export const auditNumber = (e164: string): string => `${maskPhone(e164)}#${phoneDestKey(e164).slice(0, 8)}`;

/** Uji kirim melewati izin pemasaran, jadi nomor pelanggan tidak boleh dipakai sebagai nomor uji. */
export async function refuseCustomerNumber(store: Pick<WoowaStore, "matchesContact">, e164s: string[]): Promise<void> {
  if (e164s.length > 0 && (await store.matchesContact(e164s))) {
    throw new CrmError(422, "NUMBER_IS_CONTACT", "Ada nomor yang tercatat sebagai kontak pelanggan. Pakai nomor tim yang tidak ada di daftar kontak.");
  }
}

export function policyDto(p: StorePolicy) {
  return {
    promotion: { start_hour: DEFAULT_LIMITS.windowStartHour, end_hour: DEFAULT_LIMITS.windowEndHour, max_auto_per_24h: DEFAULT_LIMITS.maxAutoPer24h, max_promo_per_7d: DEFAULT_LIMITS.maxPromoPer7d },
    service: { start_hour: DEFAULT_LIMITS.windowStartHour, end_hour: p.service.endHour, skip_daily_limit: p.service.skipDailyLimit, max_reminders_per_event: p.service.maxRemindersPerEvent },
    quiet: { from_hour: QUIET.endHour, to_hour: QUIET.startHour },
    internal_numbers: p.internalNumbers.map((n) => maskPhone(n)),
  };
}

export async function savePolicy(svc: Svc, actor: Actor, input: z.output<typeof policySchema>) {
  if (!actor.can("settings.write")) throw new CrmError(403, "FORBIDDEN", "Hanya pemilik yang dapat mengubah pengaturan WhatsApp.");
  const cur = await svc.store.getPolicy();
  let internalNumbers = cur.internalNumbers;
  if (input.internal_numbers) {
    const list = input.internal_numbers.map((n) => normalizePhoneId(n));
    if (list.some((n) => n === null)) throw new CrmError(422, "INVALID_NUMBER", "Ada nomor uji internal yang tidak valid.");
    internalNumbers = [...new Set(list as string[])];
    await refuseCustomerNumber(svc.store, internalNumbers);
  }
  const next: StorePolicy = { service: { endHour: input.service.end_hour, skipDailyLimit: input.service.skip_daily_limit, maxRemindersPerEvent: input.service.max_reminders_per_event }, internalNumbers };
  const now = svc.store.now();
  await svc.store.setPolicy(next, actor.id, now);
  await svc.store.audit("woowa.policy", null, actor.id, { before: cur.service, after: next.service, test_numbers_before: cur.internalNumbers.map(auditNumber), test_numbers: next.internalNumbers.map(auditNumber) }, now);
  return policyDto(next);
}
