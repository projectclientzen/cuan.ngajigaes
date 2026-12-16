import type { IsoDay } from "@/domain/meta";
import { maybeOne, type Queryable } from "../db/tx";
import type { MetaAccountIdentity } from "./source";

/**
 * Daftarkan akun iklan (status pending_validation) pada koneksi Meta dan batasi cakupan baca ke satu toko.
 * Idempoten menurut account_ext. Identitas berasal dari sumber yang sudah divalidasi atau konfigurasi uji.
 */
export async function registerAdAccount(
  q: Queryable,
  input: { connectionId: string; identity: MetaAccountIdentity; storeId: string | null; startsOn: IsoDay },
): Promise<string> {
  const a = await maybeOne<{ id: string }>(
    q,
    `insert into ad_accounts (connection_id, account_ext, name, timezone_name, currency)
     values ($1, $2, $3, $4, $5)
     on conflict (account_ext) do update set name = excluded.name
     returning id::text`,
    [input.connectionId, input.identity.accountExt, input.identity.name, input.identity.timezoneName, input.identity.currency],
  );
  if (input.storeId) {
    await q.query(
      "insert into ad_store_links (account_id, store_id, starts_on) values ($1, $2, $3) on conflict (account_id, store_id, starts_on) do nothing",
      [a!.id, input.storeId, input.startsOn],
    );
  }
  return a!.id;
}
