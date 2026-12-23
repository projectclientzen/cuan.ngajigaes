// R-01: aplikasi dan worker bukan superuser/pemilik skema (migrasi 1160 + db:roles). Dibuktikan dengan login nyata sebagai
// peran itu, bukan SET ROLE, supaya setelan tingkat peran ikut berlaku.
import { execFile } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { Client, type Pool } from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { effectivePermissions } from "@/domain/permissions";
import type { AuthContext } from "@/server/auth";
import { UNRESTRICTED } from "@/server/auth-grants";
import { closePool } from "@/server/db/pool";
import { runRetentionNow } from "@/server/privacy/api";
import { MIGRATIONS_DIR, migrate } from "../../scripts/lib/migrate";
import { setupRoles } from "../../scripts/lib/roles";
import { seedTestData, SEED_USERS } from "../../scripts/lib/seed";
import { send, useTestMode } from "./auth-helpers";
import { connect, tempDatabase } from "./helpers";
import { asRole, testRolePasswords } from "./roles-helpers";
import { cloneSeeded, type ScalevCtx } from "./scalev-helpers";

const run = promisify(execFile);
let sc: ScalevCtx;
let app: Pool;
let worker: Pool;

beforeAll(async () => {
  sc = await cloneSeeded();
  app = sc.pool;
  worker = sc.worker;
});
afterAll(async () => {
  await closePool();
  await sc.drop();
});

const kode = (p: Pool, sql: string): Promise<string> => p.query(sql).then(() => "ok", (e: { code?: string }) => e.code ?? "?");

const tabelAppendOnly = async (): Promise<string[]> =>
  (
    await sc.admin.query<{ t: string }>(
      `select distinct g.tgrelid::regclass::text as t from pg_trigger g join pg_proc p on p.oid = g.tgfoid
        where not g.tgisinternal and p.proname in ('ng_forbid_mutation', 'ng_forbid_mutation_unless_purge', 'ng_message_events_guard', 'ng_stage_history_guard') order by 1`,
    )
  ).rows.map((r) => r.t);

describe("atribut dan batas waktu peran", () => {
  it("web, worker dan migrasi bukan superuser; web dan worker tanpa createdb, createrole, bypassrls", async () => {
    const r = (await app.query("select rolname, rolsuper, rolcreatedb, rolcreaterole, rolbypassrls, rolcanlogin from pg_roles where rolname like 'ngajigaes\\_%' order by 1")).rows;
    const biasa = { rolsuper: false, rolcreatedb: false, rolbypassrls: false, rolcanlogin: true };
    expect(r).toEqual([
      { rolname: "ngajigaes_app", ...biasa, rolcreaterole: false },
      { rolname: "ngajigaes_migrate", ...biasa, rolcreaterole: true },
      { rolname: "ngajigaes_worker", ...biasa, rolcreaterole: false },
    ]);
    expect((await app.query("select current_user as u")).rows[0]).toEqual({ u: "ngajigaes_app" });
  });

  it("statement_timeout, idle_in_transaction dan lock_timeout berlaku saat login; worker lebih longgar", async () => {
    const baca = async (p: Pool) =>
      Object.fromEntries((await p.query<{ name: string; v: string }>("select name, current_setting(name) as v from pg_settings where name in ('statement_timeout', 'idle_in_transaction_session_timeout', 'lock_timeout')")).rows.map((x) => [x.name, x.v]));
    expect(await baca(app)).toEqual({ statement_timeout: "30s", idle_in_transaction_session_timeout: "1min", lock_timeout: "10s" });
    expect(await baca(worker)).toEqual({ statement_timeout: "5min", idle_in_transaction_session_timeout: "5min", lock_timeout: "30s" });
  });
});

describe("yang ditolak untuk peran web dan worker", () => {
  it.each([
    "create table uji_ddl (id int)",
    "create temp table uji_ddl (id int)",
    "create function uji_ddl() returns int language sql as 'select 1'",
    "alter table orders add column uji_ddl int",
    "drop table orders",
    "truncate orders cascade",
    "truncate audit_log",
    "alter table audit_log disable trigger audit_log_append_only",
    "set session_replication_role = 'replica'",
    "set role ng_purge_owner",
    "set role ngajigaes_migrate",
    "insert into schema_migrations (name, checksum) values ('9999_x.sql', 'x')",
    "update agg_cost_gen set gen = 0",
    "create role uji_ddl",
  ])("%s", async (sql) => {
    expect(await kode(app, sql)).toBe("42501");
    expect(await kode(worker, sql)).toBe("42501");
  });

  it("tabel append-only: SELECT dan INSERT saja, UPDATE dan DELETE ditolak", async () => {
    const tabel = await tabelAppendOnly();
    expect(tabel).toEqual(expect.arrayContaining(["audit_log", "consent_log", "message_blocks", "message_events", "message_attempts", "stage_history"]));
    for (const t of tabel) {
      for (const p of [app, worker]) {
        const h = (await p.query("select has_table_privilege($1, 'select') as s, has_table_privilege($1, 'insert') as i, has_table_privilege($1, 'update') as u, has_table_privilege($1, 'delete') as d, has_table_privilege($1, 'truncate') as t", [t])).rows[0];
        expect(h, t).toEqual({ s: true, i: true, u: false, d: false, t: false });
        expect(await kode(p, `delete from ${t}`), t).toBe("42501");
      }
    }
  });

  it("semua tabel lain punya DML; tidak ada objek public milik superuser; PUBLIC tidak bisa memanggil pembersih", async () => {
    const tanpa = await sc.admin.query(
      `select c.relname from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
        and not (has_table_privilege('ngajigaes_app', c.oid, 'select') and (has_table_privilege('ngajigaes_app', c.oid, 'insert') or c.relname in ('schema_migrations', 'agg_cost_gen')))`,
    );
    expect(tanpa.rows).toEqual([]);
    const pemilik = await sc.admin.query<{ o: string }>(
      `select distinct pg_get_userbyid(relowner) as o from pg_class where relnamespace = 'public'::regnamespace
       union select distinct pg_get_userbyid(proowner) from pg_proc where pronamespace = 'public'::regnamespace`,
    );
    expect(pemilik.rows.map((r) => r.o).sort()).toEqual(["ng_purge_owner", "ngajigaes_migrate"]);
    const pub = await sc.admin.query("select proname from pg_proc where pronamespace = 'public'::regnamespace and prosecdef and prorettype <> 'trigger'::regtype and has_function_privilege('public', oid, 'execute')");
    expect(pub.rows).toEqual([]);
  });
});

describe("fungsi pembersih", () => {
  it("hanya worker yang bisa menghapus audit dan pesan; web hanya menyamarkan data pelanggan", async () => {
    for (const fn of ["ng_purge_audit_log", "ng_purge_messages"]) {
      expect(await kode(app, `select ${fn}(now() - interval '100 years', 1)`)).toBe("42501");
      expect(await kode(worker, `select ${fn}(now() - interval '100 years', 1)`)).toBe("ok");
    }
    for (const fn of ["ng_scrub_stage_history_reason", "ng_scrub_provider_ref"]) {
      expect(await kode(app, `select ${fn}('${sc.demo.storeUuid}', '${sc.demo.storeUuid}')`)).toBe("ok");
    }
  });

  it("retensi nyata yang diminta lewat web diantrekan ke worker, bukan dijalankan web", async () => {
    useTestMode(sc.url);
    const ownerId = (await app.query<{ id: string }>("select id from users where login = 'owner@ngajigaes.test'")).rows[0]!.id;
    const owner: AuthContext = { user: { id: ownerId, login: "owner", name: "owner", initials: "OW", role: "owner", roles: ["owner"] }, role: "owner", storeId: "store-demo", storeUuid: sc.demo.storeUuid, grants: UNRESTRICTED, permissions: effectivePermissions("owner", false), simulation: true, sessionId: null, mfaVerifiedAt: null };
    await app.query("insert into audit_log (entity, entity_id, action, at) values ('order', 'retensi-web', 'uji', now() - interval '10 years')");
    const res = await runRetentionNow(owner, send("POST", "/privacy/retention/run", { dry_run: false }));
    expect(res.status).toBe(202);
    expect((await app.query("select count(*)::int as n from jobs where kind = 'ops.retention' and dedupe_key like 'ops-retention:manual:%'")).rows[0]).toEqual({ n: 1 });
    expect((await app.query("select count(*)::int as n from audit_log where entity_id = 'retensi-web'")).rows[0]).toEqual({ n: 1 });
    expect((await app.query("select count(*)::int as n from audit_log where action = 'retention.requested'")).rows[0]).toEqual({ n: 1 });
  });
});

/** Salinan folder migrasi: hanya berkas yang lolos saringan, ditambah berkas buatan. */
function folderMigrasi(saring: (f: string) => boolean, tambah: Record<string, string> = {}): string {
  const d = mkdtempSync(join(tmpdir(), "ng-mig-"));
  for (const f of readdirSync(MIGRATIONS_DIR).filter(saring)) copyFileSync(join(MIGRATIONS_DIR, f), join(d, f));
  for (const [f, sql] of Object.entries(tambah)) writeFileSync(join(d, f), sql);
  return d;
}

describe("jalur pemasangan", () => {
  const serverUrl = () => inject("serverUrl");

  it("database lama milik superuser (staging): db:roles memindah kepemilikan, peran migrasi meneruskan migrasi; tabel baru ikut ter-grant", async () => {
    const db = await tempDatabase(serverUrl());
    const lama = folderMigrasi((f) => f < "1160");
    const baru = folderMigrasi(() => true, {
      "1199_uji_tabel_baru.sql": "create table uji_biasa (id int generated always as identity, v int); create table uji_bukti (v int); create trigger uji_bukti_append_only before update or delete on uji_bukti for each row execute function ng_forbid_mutation();",
    });
    try {
      await migrate(db.url, { dir: lama });
      await seedTestData(db.url, Object.fromEntries(SEED_USERS.map((u) => [u.login, "sandi-uji-peran-database"])));
      await setupRoles(db.url, testRolePasswords(serverUrl()));
      await setupRoles(db.url); // aman diulang, tanpa mengubah sandi
      const owner = asRole(db.url, "migrate");
      expect((await migrate(owner, { dir: baru })).applied).toEqual(expect.arrayContaining(["1160_peran_aplikasi.sql", "1199_uji_tabel_baru.sql"]));
      expect((await migrate(owner, { dir: baru })).applied).toEqual([]);
      await setupRoles(db.url);
      const c = await connect(asRole(db.url, "app"));
      try {
        expect((await c.query("select count(*)::int as n from orders")).rows[0].n).toBeGreaterThan(0);
        await c.query("insert into uji_biasa (v) values (1); update uji_biasa set v = 2; delete from uji_biasa");
        await c.query("insert into uji_bukti values (1)");
        await expect(c.query("delete from uji_bukti")).rejects.toMatchObject({ code: "42501" });
      } finally {
        await c.end();
      }
    } finally {
      rmSync(lama, { recursive: true, force: true });
      rmSync(baru, { recursive: true, force: true });
      await db.drop();
    }
  }, 60_000);

  it("pemulihan pg_dump --no-owner --no-privileges: db:roles mengembalikan hak, pemilik fungsi dan batasnya", async () => {
    const db = await tempDatabase(serverUrl());
    const dir = mkdtempSync(join(tmpdir(), "ng-dump-"));
    try {
      const berkas = join(dir, "db.dump");
      await run("pg_dump", ["--format=custom", "--no-owner", "--no-privileges", `--file=${berkas}`, sc.adminUrl]);
      expect(readFileSync(berkas).length).toBeGreaterThan(0);
      await run("pg_restore", ["--no-owner", "--no-privileges", "--exit-on-error", `--dbname=${db.url}`, berkas]);
      await setupRoles(db.url);
      const a = new Client({ connectionString: asRole(db.url, "app") });
      const w = new Client({ connectionString: asRole(db.url, "worker") });
      await a.connect();
      await w.connect();
      try {
        await a.query("select count(*) from orders");
        await expect(a.query("delete from audit_log")).rejects.toMatchObject({ code: "42501" });
        await expect(a.query("select ng_purge_audit_log(now(), 1)")).rejects.toMatchObject({ code: "42501" });
        await w.query("select ng_purge_audit_log(now() - interval '100 years', 1)");
        await w.query("insert into audit_log (entity, entity_id, action, at) values ('order', 'pulih', 'uji', now() - interval '10 years')");
        expect(Number((await w.query("select ng_purge_audit_log(now() - interval '1 year', 100) as n")).rows[0].n)).toBeGreaterThanOrEqual(1);
      } finally {
        await a.end();
        await w.end();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
      await db.drop();
    }
  }, 60_000);

  it("pg_dump sebagai peran web (backup terjadwal) berjalan", async () => {
    await run("pg_dump", ["--format=custom", "--no-owner", "--no-privileges", "--no-sync", "--file=/dev/null", sc.url]);
  });

  it("db:roles menolak dijalankan bukan superuser", async () => {
    await expect(setupRoles(sc.url)).rejects.toThrow(/superuser/);
  });
});
