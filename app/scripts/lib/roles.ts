// Persiapan peran PostgreSQL oleh SUPERUSER (migrasi 1160). Aman diulang: di database baru (sebelum migrasi pertama), di
// database lama milik superuser (staging) dan sesudah pemulihan backup (--no-owner --no-privileges).
import { Client } from "pg";
import { databaseName, parseDbUrl } from "../../src/server/db/url";

export const ROLES = { migrate: "ngajigaes_migrate", app: "ngajigaes_app", worker: "ngajigaes_worker" } as const;
export type RoleKind = keyof typeof ROLES;
export type RolePasswords = Partial<Record<RoleKind, string>>;

/** URL yang sama dengan pengguna dan sandi lain. */
export function withUser(url: string, user: string, password: string): string {
  const u = parseDbUrl(url);
  u.username = encodeURIComponent(user);
  u.password = encodeURIComponent(password);
  return u.toString();
}

// Fungsi pembersih (0960, 1090) dimiliki ng_purge_owner; semua objek lain di skema public dimiliki peran migrasi.
const PURGE_FUNCTIONS = ["ng_purge_audit_log", "ng_purge_messages", "ng_scrub_stage_history_reason", "ng_scrub_provider_ref"];

const SQL_ROLES = `
do $$
declare
  r record;
  pg16 boolean := current_setting('server_version_num')::int >= 160000;
begin
  for r in select * from (values
    ('ngajigaes_migrate', 'login createrole inherit'),
    ('ngajigaes_app', 'login nocreaterole inherit'),
    ('ngajigaes_worker', 'login nocreaterole inherit'),
    ('ng_purge_owner', 'nologin nocreaterole noinherit'),
    ('ng_purge_runner', 'nologin nocreaterole noinherit')
  ) as v(name, attrs)
  loop
    begin
      execute format('create role %I', r.name);
    exception when duplicate_object or unique_violation then null;
    end;
    begin
      execute format('alter role %I %s nosuperuser nocreatedb nobypassrls', r.name, r.attrs);
      -- ADMIN untuk peran migrasi: 0960/1090 memberi dirinya ng_purge_owner sebentar, 1160 mengatur keanggotaan worker.
      if r.name <> 'ngajigaes_migrate' then
        execute format('grant %I to ngajigaes_migrate with admin option%s', r.name, case when pg16 then ', inherit false, set false' else '' end);
      end if;
    exception when unique_violation or internal_error then null; -- serentak dengan database lain di cluster yang sama
    end;
  end loop;
  -- Web tidak boleh memegang hak penghapusan, sekalipun pernah diberikan manual.
  if exists (select 1 from pg_auth_members m join pg_roles g on g.oid = m.roleid join pg_roles u on u.oid = m.member
              where u.rolname = 'ngajigaes_app' and g.rolname in ('ng_purge_runner', 'ng_purge_owner')) then
    revoke ng_purge_runner, ng_purge_owner from ngajigaes_app;
  end if;
end $$;`;

const SQL_OWNERSHIP = `
do $$
declare
  o record;
begin
  execute format('alter database %I owner to ngajigaes_migrate', current_database());
  alter schema public owner to ngajigaes_migrate;
  -- Sequence milik kolom identity ikut pindah bersama tabelnya.
  for o in
    select c.oid::regclass as name, case c.relkind when 'v' then 'view' when 'm' then 'materialized view' when 'S' then 'sequence' else 'table' end as kind
      from pg_class c
     where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'S') and c.relowner <> 'ngajigaes_migrate'::regrole
       and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype in ('a', 'i', 'e') and c.relkind = 'S')
  loop
    execute format('alter %s %s owner to ngajigaes_migrate', o.kind, o.name);
  end loop;
  for o in
    select p.oid::regprocedure as name, case when p.proname = any(TG_PURGE) then 'ng_purge_owner' else 'ngajigaes_migrate' end as owner
      from pg_proc p
     where p.pronamespace = 'public'::regnamespace and p.prokind in ('f', 'p')
       and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
  loop
    execute format('alter routine %s owner to %I', o.name, o.owner);
  end loop;
  for o in
    select format('%I.%I', 'public', t.typname) as name from pg_type t
     where t.typnamespace = 'public'::regnamespace and t.typtype in ('e', 'd') and t.typowner <> 'ngajigaes_migrate'::regrole
  loop
    execute format('alter type %s owner to ngajigaes_migrate', o.name);
  end loop;

  if to_regprocedure('public.ng_apply_role_grants()') is not null then
    perform public.ng_apply_role_grants();
  else
    -- 1160 belum diterapkan: 0960/1090 (dijalankan peran migrasi) memindah pemilik fungsi ke ng_purge_owner, yang
    -- butuh CREATE pada skema. Dicabut lagi oleh ng_apply_role_grants().
    grant create on schema public to ng_purge_owner;
    grant usage on schema public to ng_purge_owner;
  end if;
end $$;`.replace("TG_PURGE", `array[${PURGE_FUNCTIONS.map((f) => `'${f}'`).join(", ")}]`);

/** `adminUrl` harus superuser dan menunjuk database aplikasi. Sandi yang tidak diberikan tidak diubah. */
export async function setupRoles(adminUrl: string, passwords: RolePasswords = {}): Promise<void> {
  const c = new Client({ connectionString: adminUrl, application_name: "ngajigaes-roles" });
  await c.connect();
  try {
    const su = await c.query<{ rolsuper: boolean }>("select rolsuper from pg_roles where rolname = current_user");
    if (!su.rows[0]?.rolsuper) throw new Error(`db:roles butuh superuser pada database ${databaseName(adminUrl)}.`);
    // Kunci advisory yang sama dengan runner migrasi: tidak pernah berjalan bersamaan dengan migrasi.
    await c.query("select pg_advisory_lock($1)", [7_265_001]);
    await c.query("BEGIN");
    await c.query(SQL_ROLES);
    for (const kind of Object.keys(ROLES) as RoleKind[]) {
      const pw = passwords[kind];
      // ALTER ROLE tidak menerima parameter; escapeLiteral milik pg. password_encryption bawaan server (scram) menyimpan hash.
      if (pw) await c.query(`alter role ${ROLES[kind]} password ${c.escapeLiteral(pw)}`);
    }
    await c.query(SQL_OWNERSHIP);
    await c.query("COMMIT");
  } catch (e) {
    await c.query("ROLLBACK").catch(() => undefined);
    throw e;
  } finally {
    await c.end();
  }
}
