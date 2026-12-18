// Seed telepon sintetis untuk APP_MODE=test (A7): kontak berizin, tanpa izin, opt-out, nomor ganda dan belum terverifikasi,
// agar staging punya data uji WooWa/CRM lengkap. Idempoten (nomor yang sudah ada dilewati). Nomor 0812 0000 01xx adalah
// rentang sintetis; tidak ada nomor asli. Nilai nomor dienkripsi dengan IDENTITY_KEY (kunci pengembangan di test).
import { createHmac } from "node:crypto";
import type { Pool } from "pg";
import { normalizePhoneId } from "../../src/domain/woowa/phone";
import { encryptValue, phoneDestKey } from "../../src/server/woowa/identity";

export type PhoneScenario = "berizin" | "tanpa_izin" | "opt_out" | "ganda" | "belum_verifikasi";

export interface SeedPhone {
  key: string;
  scenario: PhoneScenario;
  raw: string;
  verified?: boolean;
}

export const SEED_PHONES: readonly SeedPhone[] = [
  { key: "berizin-1", scenario: "berizin", raw: "0812-0000-0101" },
  { key: "berizin-2", scenario: "berizin", raw: "+62 812 0000 0102" },
  { key: "berizin-3", scenario: "berizin", raw: "081200000103" },
  { key: "tanpa-izin-1", scenario: "tanpa_izin", raw: "081200000111" },
  { key: "tanpa-izin-2", scenario: "tanpa_izin", raw: "081200000112" },
  { key: "opt-out-1", scenario: "opt_out", raw: "081200000121" },
  { key: "opt-out-2", scenario: "opt_out", raw: "+6281200000122" },
  // Nomor yang sama pada dua kontak dengan format berbeda: audiens harus menjadikannya satu penerima.
  { key: "ganda-a", scenario: "ganda", raw: "081200000131" },
  { key: "ganda-b", scenario: "ganda", raw: "+6281200000131" },
  { key: "belum-verifikasi", scenario: "belum_verifikasi", raw: "081200000141", verified: false },
];

export interface SeedPhonesResult {
  created: number;
  existing: number;
  byScenario: Record<string, number>;
}

/** Hash pencarian sengaja dari nilai mentah: dua format nomor sama lolos indeks unik, seperti kesalahan ingest yang dijaga audiens. */
const lookupHash = (raw: string): string => createHmac("sha256", "seed-woowa").update(raw).digest("hex");

export async function seedPhones(pool: Pool, storeCode = "store-demo", now = new Date("2026-12-15T00:20:00Z")): Promise<SeedPhonesResult> {
  const store = (await pool.query<{ id: string }>("select id from stores where code = $1", [storeCode])).rows[0];
  if (!store) throw new Error("Toko tidak ditemukan. Jalankan `npm run db:seed:test` lebih dulu.");
  const out: SeedPhonesResult = { created: 0, existing: 0, byScenario: {} };
  for (const p of SEED_PHONES) {
    const exists = await pool.query("select 1 from identities i join contacts c on c.id = i.contact_id where c.store_id = $1 and i.kind = 'phone' and i.namespace = 'wa' and i.lookup_hash = $2", [store.id, lookupHash(p.raw)]);
    if (exists.rowCount) {
      out.existing++;
      continue;
    }
    const c = (await pool.query<{ id: string }>("select c.id from contacts c where c.store_id = $1 and c.erased_at is null and ng_contact_consent(c.id, 'marketing') = 'none' and not exists (select 1 from identities i where i.contact_id = c.id and i.kind = 'phone') order by c.first_seen, c.id limit 1", [store.id])).rows[0];
    if (!c) throw new Error("Tidak ada kontak tanpa nomor dan tanpa izin untuk diberi nomor seed. Jalankan `npm run db:seed:test` lebih dulu.");
    const e164 = normalizePhoneId(p.raw);
    if (!e164) throw new Error(`Nomor seed tidak valid: ${p.key}`);
    const verified = p.verified !== false;
    const id = (
      await pool.query<{ id: string }>("insert into identities (contact_id, kind, namespace, lookup_hash, value_enc, verified_at) values ($1, 'phone', 'wa', $2, $3, $4) returning id", [c.id, lookupHash(p.raw), encryptValue(p.raw), verified ? now : null])
    ).rows[0]!.id;
    const consent = (status: "granted" | "revoked", at: Date) =>
      pool.query("insert into consent_log (identity_id, purpose, status, source, proof_ref, policy_version, recorded_at) values ($1, 'marketing', $2, 'seed_woowa', $3, 'seed-1', $4)", [id, status, `seed:${p.key}:${status}`, at]);
    if (p.scenario !== "tanpa_izin") await consent("granted", now);
    if (p.scenario === "opt_out") {
      await consent("revoked", new Date(now.getTime() + 1000));
      await pool.query("insert into message_blocks (store_id, dest_key, source, evidence, blocked_at) values ($1, $2, 'seed_woowa', $3, $4) on conflict (store_id, dest_key) do nothing", [store.id, phoneDestKey(e164), `seed:${p.key}`, new Date(now.getTime() + 1000)]);
    }
    out.created++;
    out.byScenario[p.scenario] = (out.byScenario[p.scenario] ?? 0) + 1;
  }
  return out;
}
