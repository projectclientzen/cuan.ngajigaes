import { cpSync, mkdtempSync, readdirSync, rmSync, writeFileSync, appendFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { createDatabase, databaseExists, dropDatabase, recreateDatabase } from "../../scripts/lib/admin";
import { MIGRATIONS_DIR, migrate } from "../../scripts/lib/migrate";
import { seedTestData, SEED_USERS } from "../../scripts/lib/seed";
import { connect, tempDatabase } from "./helpers";

const serverUrl = inject("serverUrl");
const FILES = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort();

const EXPECTED_TABLES = [
  "stores", "users", "user_mfa", "auth_sessions", "auth_attempts", "products", "product_map", "access_grants", "saved_views",
  "connections", "event_inbox", "sync_runs", "audit_log", "contacts", "identities", "consent_log", "intents",
  "orders", "order_items", "payments", "refunds", "refund_lines", "store_revisions", "change_outbox", "jobs", "sim_fixtures", "schema_migrations",
];

async function tables(url: string): Promise<string[]> {
  const c = await connect(url);
  try {
    return (await c.query<{ t: string }>("select table_name as t from information_schema.tables where table_schema = 'public' order by 1")).rows.map((r) => r.t);
  } finally {
    await c.end();
  }
}

describe("migrasi", () => {
  let db: Awaited<ReturnType<typeof tempDatabase>>;
  beforeAll(async () => {
    db = await tempDatabase(serverUrl);
  });
  afterAll(async () => {
    await db.drop();
  });

  it("DB kosong -> semua migrasi diterapkan berurutan, semua tabel P2 ada", async () => {
    expect(await tables(db.url)).toEqual([]);
    const r = await migrate(db.url);
    expect(r.applied).toEqual(FILES);
    expect(r.skipped).toEqual([]);
    const t = await tables(db.url);
    for (const name of EXPECTED_TABLES) expect(t, name).toContain(name);
  });

  it("idempoten: dijalankan dua kali tidak menerapkan apa pun lagi", async () => {
    const r = await migrate(db.url);
    expect(r.applied).toEqual([]);
    expect(r.skipped).toEqual(FILES);
    const c = await connect(db.url);
    const n = await c.query("select count(*)::int as n from schema_migrations");
    await c.end();
    expect(n.rows[0].n).toBe(FILES.length);
  });

  describe("integritas berkas", () => {
    let dir: string;
    let d2: Awaited<ReturnType<typeof tempDatabase>>;
    beforeAll(async () => {
      dir = mkdtempSync(join(tmpdir(), "ng-mig-"));
      cpSync(MIGRATIONS_DIR, dir, { recursive: true });
      d2 = await tempDatabase(serverUrl);
      await migrate(d2.url, { dir });
    });
    afterAll(async () => {
      rmSync(dir, { recursive: true, force: true });
      await d2.drop();
    });

    it("menolak berkas yang berubah setelah diterapkan", async () => {
      appendFileSync(join(dir, FILES[0]!), "\n-- diubah\n");
      await expect(migrate(d2.url, { dir })).rejects.toThrow(/checksum berbeda/);
      cpSync(join(MIGRATIONS_DIR, FILES[0]!), join(dir, FILES[0]!));
    });

    it("menolak berkas yang hilang", async () => {
      unlinkSync(join(dir, FILES[1]!));
      await expect(migrate(d2.url, { dir })).rejects.toThrow(/berkasnya tidak ada/);
      cpSync(join(MIGRATIONS_DIR, FILES[1]!), join(dir, FILES[1]!));
    });

    it("migrasi baru diterapkan; migrasi gagal dibatalkan seluruhnya (atomik)", async () => {
      writeFileSync(join(dir, "9900_tambahan.sql"), "create table tambahan_ok (id int);\n");
      expect((await migrate(d2.url, { dir })).applied).toEqual(["9900_tambahan.sql"]);
      writeFileSync(join(dir, "9901_rusak.sql"), "create table setengah_jadi (id int);\nselect * from tabel_tidak_ada;\n");
      await expect(migrate(d2.url, { dir })).rejects.toThrow(/9901_rusak.sql gagal/);
      const t = await tables(d2.url);
      expect(t).not.toContain("setengah_jadi");
      const c = await connect(d2.url);
      const r = await c.query("select 1 from schema_migrations where name = '9901_rusak.sql'");
      await c.end();
      expect(r.rowCount).toBe(0);
    });

    it("menolak BEGIN/COMMIT di dalam berkas dan nomor ganda", async () => {
      writeFileSync(join(dir, "9902_tx.sql"), "begin;\nselect 1;\ncommit;\n");
      await expect(migrate(d2.url, { dir })).rejects.toThrow(/BEGIN\/COMMIT/);
      unlinkSync(join(dir, "9902_tx.sql"));
      unlinkSync(join(dir, "9901_rusak.sql"));
      writeFileSync(join(dir, "9900_lain.sql"), "select 1;\n");
      await expect(migrate(d2.url, { dir })).rejects.toThrow(/Nomor migrasi ganda/);
    });
  });

  it("reset + pemulihan: DB dikosongkan lalu migrasi + seed memulihkan data yang sama", async () => {
    const d = await tempDatabase(serverUrl);
    try {
      await migrate(d.url);
      const passwords = Object.fromEntries(SEED_USERS.map((u) => [u.login, "sandi-uji-12345"]));
      await seedTestData(d.url, passwords);
      const snap = async () => {
        const c = await connect(d.url);
        try {
          const r = await c.query(
            `select (select count(*)::int from orders) o, (select sum(goods_net)::text from orders) rp,
                    (select count(*)::int from contacts) c, (select string_agg(id::text, ',' order by id) from orders) ids`,
          );
          return r.rows[0];
        } finally {
          await c.end();
        }
      };
      const before = await snap();
      expect(before.o).toBe(1035);

      await recreateDatabase(d.url);
      expect(await databaseExists(serverUrl, d.name)).toBe(true);
      expect(await tables(d.url)).toEqual([]);

      await migrate(d.url);
      await seedTestData(d.url, passwords);
      expect(await snap()).toEqual(before); // seed deterministik: ID dan jumlah sama

      // seed ulang tanpa reset juga idempoten
      await seedTestData(d.url, passwords);
      expect(await snap()).toEqual(before);
    } finally {
      await d.drop();
    }
  });

  it("createDatabase/dropDatabase menolak nama berbahaya", async () => {
    await expect(createDatabase(serverUrl, "x; drop database postgres")).rejects.toThrow(/tidak valid/);
    await expect(dropDatabase(serverUrl, "Besar")).rejects.toThrow(/tidak valid/);
  });
});
