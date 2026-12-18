// Data latihan pemulihan (hanya untuk DB latihan, bukan produksi): satu kontak opt-out, pesan keluar, pesan unknown dan pesan antre.
// Membuat verifikasi pasca-restore bermakna (opt-out dan pesan terkirim ada isinya). Tanpa nomor telepon nyata: hash dan nilai sintetis.
import { Client } from "pg";
import { assertSafeDatabaseUrl, databaseName, resolveDatabaseUrl } from "../src/server/db/url";

async function main() {
  const url = resolveDatabaseUrl();
  if (!url) throw new Error("DATABASE_URL belum diatur.");
  assertSafeDatabaseUrl(url);
  if (!/^ngajigaes_(drill|restore)/.test(databaseName(url))) throw new Error("Fixture hanya untuk database ngajigaes_drill*.");
  const c = new Client({ connectionString: url });
  await c.connect();
  try {
    await c.query("BEGIN");
    const store = (await c.query<{ id: string }>("select id from stores where code = 'store-demo'")).rows[0]!.id;
    const contacts = (await c.query<{ id: string }>("select id from contacts where store_id = $1 order by id limit 3", [store])).rows.map((r) => r.id);
    const ident: string[] = [];
    for (const [i, cid] of contacts.entries()) {
      const r = await c.query<{ id: string }>(
        "insert into identities (contact_id, kind, namespace, lookup_hash, value_enc, verified_at) values ($1, 'phone', 'drill', $2, 'sintetis', now()) returning id",
        [cid, `drill-hash-${i}`],
      );
      ident.push(r.rows[0]!.id);
    }
    // kontak 0 dan 1 memberi izin; kontak 2 mencabut (opt-out)
    for (const [i, id] of ident.entries()) {
      await c.query("insert into consent_log (identity_id, purpose, status, source, proof_ref) values ($1, 'marketing', 'granted', 'drill', 'bukti-sintetis')", [id]);
      if (i === 2) await c.query("insert into consent_log (identity_id, purpose, status, source, proof_ref, recorded_at) values ($1, 'marketing', 'revoked', 'stop_keyword', 'bukti-sintetis', now() + interval '1 second')", [id]);
    }
    await c.query("insert into message_blocks (store_id, dest_key, source, evidence) values ($1, 'drill-dest-2', 'stop_keyword', 'sintetis')", [store]);
    const msg = (n: number, contact: string, status: string, purpose: string, extra = "") =>
      c.query(
        `insert into messages (store_id, source, source_ref, contact_id, dest_key, purpose, template_key, template_version, dedup_key, status, not_before, claimed_at, accepted_at, provider_ref, mode)
         values ($1, 'postpurchase', $2, $3, $4, $5, 'drill', 1, $6, $7, now(), ${status === "queued" ? "null" : "now()"}, ${status === "accepted" ? "now()" : "null"}, ${status === "accepted" ? "'prov-drill-" + n + "'" : "null"}, 'simulation')`.replace("{extra}", extra),
        [store, `drill-${n}`, contact, `drill-dest-${n}`, purpose, `drill-dedup-${n}`, status],
      );
    await msg(0, contacts[0]!, "accepted", "post_purchase");
    await msg(1, contacts[1]!, "accepted", "info");
    await msg(5, contacts[1]!, "unknown", "info");
    await msg(6, contacts[0]!, "queued", "promo");
    await c.query("COMMIT");
    console.log("fixture latihan: 3 identitas (1 opt-out), 1 tujuan diblokir, 4 pesan (2 keluar, 1 unknown, 1 antre)");
  } catch (e) {
    await c.query("ROLLBACK").catch(() => undefined);
    throw e;
  } finally {
    await c.end();
  }
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
