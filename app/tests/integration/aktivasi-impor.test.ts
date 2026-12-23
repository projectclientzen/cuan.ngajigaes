import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { aturSandi, impor } from "../../scripts/aktivasi/jalankan";
import { migrate } from "../../scripts/lib/migrate";
import { effectivePermissions, type Role } from "../../src/domain/permissions";
import { keputusanIklanSchema } from "../../src/domain/saran";
import { storeRoles } from "../../src/server/auth-grants";
import { isRestricted, buildStoreGrants } from "../../src/server/auth-grants";
import { loadAccess } from "../../src/server/auth-session";
import { verifyPassword } from "../../src/server/db/password";
import { LIVE_IDENTITY_KEY, LIVE_MFA_KEY, LIVE_SESSION_SECRET } from "../kunci-uji-live";
import { connect, one, tempDatabase } from "./helpers";

const contoh = readFileSync(resolve(__dirname, "../../../eksekusi/keputusan/keputusan.contoh.yaml"), "utf8");
const ubah = (s: string, dari: string, ke: string): string => {
  expect(s).toContain(dari);
  return s.replace(dari, ke);
};

const satuOwner = readFileSync(resolve(__dirname, "../../../eksekusi/keputusan/keputusan.satu-owner.contoh.yaml"), "utf8");
const modeLive = (env: Record<string, string>) => ({ ...env, APP_MODE: "live", SESSION_SECRET: LIVE_SESSION_SECRET, MFA_ENCRYPTION_KEY: LIVE_MFA_KEY, IDENTITY_KEY: LIVE_IDENTITY_KEY });

const TABEL = ["stores", "users", "access_grants", "products", "product_map", "bundle_lines", "cost_versions", "monthly_plans", "ops_settings", "audit_log", "change_outbox"] as const;

describe("aktivasi:impor", () => {
  let db: Awaited<ReturnType<typeof tempDatabase>>;
  let c: Client;
  let env: Record<string, string>;
  const jumlah = async () => {
    const q = TABEL.map((t) => `(select count(*)::int from ${t}) as ${t}`).join(", ");
    return (await c.query<Record<string, number>>(`select ${q}`)).rows[0]!;
  };

  beforeAll(async () => {
    db = await tempDatabase(inject("serverUrl"));
    await migrate(db.url);
    c = await connect(db.url);
    env = { APP_MODE: "test", DATABASE_URL: db.url };
  });
  afterAll(async () => {
    await c.end();
    await db.drop();
  });

  it("menolak demo, APP_MODE kosong dan berkas contoh di live", async () => {
    for (const APP_MODE of ["demo", undefined]) {
      await expect(impor(contoh, { terapkan: true, env: { ...env, APP_MODE: APP_MODE as string } })).rejects.toThrow(/APP_MODE=demo/);
    }
    const live = modeLive(env);
    await expect(impor(contoh, { terapkan: true, env: live })).rejects.toThrow(/contoh: true/);
    expect(Object.values(await jumlah()).every((n) => n === 0)).toBe(true);
  });

  it("menolak butir kosong tanpa menulis", async () => {
    await expect(impor(ubah(contoh, "B2.5: setuju", "B2.5:"), { terapkan: true, env })).rejects.toThrow(/masih kosong:\n {2}- B2\.5/);
    expect(Object.values(await jumlah()).every((n) => n === 0)).toBe(true);
  });

  it("dry-run menampilkan rencana per butir tanpa menulis", async () => {
    const h = await impor(contoh, { terapkan: false, env });
    expect(new Set(h.perubahan.map((p) => p.butir))).toEqual(new Set(["B1.1", "B1.2", "B2.1", "B2.4", "B3.1", "B3.2", "B3.3", "B4", "B5", "catatan"]));
    expect(Object.values(await jumlah()).every((n) => n === 0)).toBe(true);
  });

  it("satu butir gagal saat ditulis: semua dibatalkan, termasuk yang sudah ditulis layanan", async () => {
    // Pemicu buatan menggagalkan penulisan pengaturan operasi, yaitu langkah setelah toko, pengguna, produk, HPP dan target.
    await c.query("create function uji_gagal() returns trigger language plpgsql as $$ begin raise exception 'gagal buatan'; end $$");
    await c.query("create trigger uji_gagal before insert on ops_settings for each row execute function uji_gagal()");
    try {
      await expect(impor(contoh, { terapkan: true, env })).rejects.toThrow(/B4 .*gagal buatan/);
      expect(Object.values(await jumlah()).every((n) => n === 0)).toBe(true);
    } finally {
      await c.query("drop trigger uji_gagal on ops_settings");
      await c.query("drop function uji_gagal()");
    }
  });

  it("terapkan menulis sesuai berkas dan tercatat sebagai aksi pemilik", async () => {
    const rencana = await impor(contoh, { terapkan: false, env });
    const h = await impor(contoh, { terapkan: true, env });
    expect(h.perubahan).toEqual(rencana.perubahan);

    const plan = await one<Record<string, string>>(c, "select revenue_goal::text g, spend_limit::text s, test_limit::text t, basis, version::text v, month::text m from monthly_plans");
    expect(plan).toEqual({ g: "50000000", s: "10000000", t: "1500000", basis: "paid_revenue", v: "1", m: "2027-01-01" });
    expect((await c.query("select p.sku, v.unit_cost::int c, v.zero_confirmed z from cost_versions v join products p on p.id = v.product_id order by p.sku")).rows).toEqual([
      { sku: "EBOOK-CONTOH", c: 0, z: true },
      { sku: "KELAS-CONTOH", c: 25000, z: false },
      { sku: "PAKET-CONTOH", c: 25000, z: false },
    ]);
    expect((await one<{ n: string }>(c, "select count(*) n from bundle_lines")).n).toBe("2");
    const set = await c.query("select key, value, decision from ops_settings order by key");
    expect(set.rows.map((r) => [r.key, r.decision])).toEqual([["aktivasi.keputusan", "decided"], ["alerts.config", "decided"], ["retention.policy", "decided"]]);
    // Bentuk yang ditulis terbaca utuh oleh mesin saran (tidak ada butir yang gugur ke bawaan).
    expect(keputusanIklanSchema.parse(set.rows[0].value)).toEqual({ "B1.6": 2, "B1.7": { kali_target_cpa: 2 }, "B1.8": { "EBOOK-CONTOH": 40000, "KELAS-CONTOH": "hitung_dari_margin" } });
    expect(set.rows[1].value).toMatchObject({ channel: "telegram", recipient_ref: "env:ALERT_CHAT_ID", token_ref: "env:ALERT_BOT_TOKEN" });

    const owner = (await one<{ id: string }>(c, "select id from users where login = 'pemilik-contoh'")).id;
    const audit = await c.query<{ action: string; actor_id: string }>("select action, actor_id from audit_log");
    expect(new Set(audit.rows.map((r) => r.actor_id))).toEqual(new Set([owner]));
    expect(new Set(audit.rows.map((r) => r.action))).toEqual(
      new Set(["aktivasi.store.create", "aktivasi.user.create", "aktivasi.product.create", "aktivasi.product.map", "aktivasi.access", "product.update", "finance.cost.add", "target.save", "retention.policy", "alerts.config", "aktivasi.catatan", "aktivasi.impor"]),
    );
    expect((await c.query("select 1 from users where password_hash is not null")).rowCount).toBe(0);
  });

  it("idempoten: jalan kedua 0 perubahan dan tidak menulis apa pun", async () => {
    const sebelum = await jumlah();
    expect((await impor(contoh, { terapkan: true, env })).perubahan).toEqual([]);
    expect(await jumlah()).toEqual(sebelum);
  });

  it("peran dan cakupan toko benar setelah impor", async () => {
    const lihat = async (login: string) => {
      const u = await one<{ id: string; roles: Role[]; mfa_required: boolean }>(c, "select id, roles, mfa_required from users where login = $1", [login]);
      const akses = await loadAccess(c, u.id);
      const g = (await buildStoreGrants(c, u.id, akses[0]!.storeUuid, akses))!;
      return { u, g, toko: akses.map((a) => a.code), izin: effectivePermissions(storeRoles(akses, akses[0]!.storeUuid), isRestricted(g)) };
    };
    const pemilik = await lihat("pemilik-contoh");
    expect(pemilik.u).toMatchObject({ roles: ["owner", "marketing"], mfa_required: true });
    expect(pemilik.izin).toContain("privacy.manage");
    const uang = await lihat("keuangan-contoh");
    expect(uang.u.mfa_required).toBe(true);
    expect(uang.izin).toContain("finance.write");
    expect(uang.izin).not.toContain("targets.write");
    const cs = await lihat("cs-contoh");
    expect(cs).toMatchObject({ toko: ["toko-contoh"], u: { mfa_required: false } });
    expect(cs.g.assignedOnly).toBe(true);
    expect(cs.izin).not.toContain("finance.read");
    expect(cs.izin).not.toContain("broadcasts.write");
  });

  it("perubahan berkas: hanya selisih, HPP tidak ditimpa, toko kedua terpisah", async () => {
    await expect(impor(ubah(contoh, "KELAS-CONTOH: 25000", "KELAS-CONTOH: 30000"), { terapkan: true, env })).rejects.toThrow(/B3\.3: KELAS-CONTOH sudah punya HPP berbeda/);

    let s = ubah(contoh, "B1.1:                             # toko tahap awal\n", "B1.1:\n  - { kode: toko-kedua, nama: Toko Kedua }\n");
    for (const [a, b] of [["50000000 }", "50000000, toko-kedua: 1000000 }"], ["10000000 }", "10000000, toko-kedua: 0 }"], ["1500000 }", "1500000, toko-kedua: 0 }"]] as const) s = ubah(s, a, b);
    s = ubah(s, "peran: [keuangan], toko: [toko-contoh]", "peran: [keuangan], toko: [toko-kedua]");
    s = ubah(s, "peran: [pemilik, marketing], toko: [toko-contoh]", "peran: [pemilik, marketing], toko: [toko-contoh, toko-kedua]");
    const h = await impor(s, { terapkan: true, env });
    expect(h.perubahan.map((p) => p.butir).sort()).toEqual(["B1.1", "B1.2", "B2.1", "B2.1", "B2.1"]);
    const akses = await c.query("select u.login, s.code from access_grants g join users u on u.id = g.user_id join stores s on s.id = g.store_id where u.login <> 'cs-contoh' order by 1, 2");
    expect(akses.rows).toEqual([
      { login: "keuangan-contoh", code: "toko-kedua" },
      { login: "pemilik-contoh", code: "toko-contoh" },
      { login: "pemilik-contoh", code: "toko-kedua" },
    ]);
    expect((await impor(s, { terapkan: true, env })).perubahan).toEqual([]);
  });

  it("peran ganda dan peran per toko ditulis ke akses toko, idempoten", async () => {
    let s = ubah(contoh, "B1.1:                             # toko tahap awal\n", "B1.1:\n  - { kode: toko-kedua, nama: Toko Kedua }\n");
    for (const [a, b] of [["50000000 }", "50000000, toko-kedua: 1000000 }"], ["10000000 }", "10000000, toko-kedua: 0 }"], ["1500000 }", "1500000, toko-kedua: 0 }"]] as const) s = ubah(s, a, b);
    s = ubah(s, "peran: [keuangan], toko: [toko-contoh]", "peran: [marketing, keuangan], toko: [toko-contoh, toko-kedua], peran_toko: { toko-kedua: [cs] }");
    s = ubah(s, "peran: [pemilik, marketing], toko: [toko-contoh]", "peran: [pemilik, marketing], toko: [toko-contoh, toko-kedua]");
    await impor(s, { terapkan: true, env });
    const peran = await c.query("select s.code, g.roles, u.roles as akun from access_grants g join users u on u.id = g.user_id join stores s on s.id = g.store_id where u.login = 'keuangan-contoh' order by 1");
    expect(peran.rows).toEqual([
      { code: "toko-contoh", roles: ["marketing", "finance"], akun: ["marketing", "finance", "cs"] },
      { code: "toko-kedua", roles: ["cs"], akun: ["marketing", "finance", "cs"] },
    ]);
    expect((await impor(s, { terapkan: true, env })).perubahan).toEqual([]);
    // Hanya peran yang berubah: satu butir akses per toko yang terdampak, tanpa menghapus baris akses.
    const h = await impor(ubah(s, "peran_toko: { toko-kedua: [cs] }", "peran_toko: { toko-kedua: [keuangan] }"), { terapkan: true, env });
    expect(h.perubahan.map((p) => p.teks)).toEqual([expect.stringMatching(/^ubah pengguna keuangan-contoh/), expect.stringMatching(/akses keuangan-contoh di toko-kedua: peran keuangan$/)]);
  });

  it("atur sandi: minimal 12 karakter, hanya hash tersimpan, tercatat", async () => {
    await expect(aturSandi(c, "cs-contoh", "pendek")).rejects.toThrow(/minimal 12/);
    await aturSandi(c, "cs-contoh", "sandi-uji-sintetis-1");
    const u = await one<{ password_hash: string }>(c, "select password_hash from users where login = 'cs-contoh'");
    expect(await verifyPassword("sandi-uji-sintetis-1", u.password_hash)).toBe(true);
    expect((await c.query("select 1 from audit_log where action = 'access.password.set' and after_redacted is null")).rowCount).toBe(1);
  });

  it("perintah npm: dry-run lalu cek berjalan dari CLI", () => {
    const run = (skrip: string) =>
      execFileSync("npm", ["run", "-s", skrip, "--", "--berkas", "../eksekusi/keputusan/keputusan.contoh.yaml"], { env: { ...process.env, ...env }, encoding: "utf8", cwd: resolve(__dirname, "../..") });
    expect(run("aktivasi:cek")).toMatch(/Lengkap dan sah/);
    expect(run("aktivasi:impor")).toMatch(/DRY-RUN/);
  });
});

describe("aktivasi:impor satu pemilik di live", () => {
  let db: Awaited<ReturnType<typeof tempDatabase>>;
  let c: Client;
  let live: Record<string, string>;
  const asli = satuOwner.replace("contoh: true", "contoh: false").replaceAll("pemilik@ganti.example", "pemilik@usaha-contoh.id");

  beforeAll(async () => {
    db = await tempDatabase(inject("serverUrl"));
    await migrate(db.url);
    c = await connect(db.url);
    live = modeLive({ DATABASE_URL: db.url });
  });
  afterAll(async () => {
    await c.end();
    await db.drop();
  });

  it("menolak login berdomain cadangan (.test, .example) tanpa menulis", async () => {
    for (const login of ["owner@ngajigaes.test", "pemilik@ganti.example"]) {
      const berkas = satuOwner.replace("contoh: true", "contoh: false").replaceAll("pemilik@ganti.example", login);
      await expect(impor(berkas, { terapkan: true, env: live })).rejects.toThrow(/akun uji/);
    }
    expect((await one<{ n: number }>(c, "select count(*)::int n from users")).n).toBe(0);
  });

  it("menolak toko tanpa ID Scalev di live tanpa menulis", async () => {
    await expect(impor(asli.replace(', id_scalev: "1234567"', ""), { terapkan: true, env: live })).rejects.toThrow(/belum berisi id_scalev/);
    expect((await one<{ n: number }>(c, "select count(*)::int n from stores")).n).toBe(0);
  });

  it("membuat tepat satu pemilik ber-login email, MFA wajib, tanpa sandi", async () => {
    const h = await impor(asli, { terapkan: true, env: live });
    expect(h.catatan.join("\n")).toMatch(/operator tunggal/);
    expect((await c.query("select login, roles, mfa_required, password_hash from users")).rows).toEqual([
      { login: "pemilik@usaha-contoh.id", roles: ["owner", "marketing"], mfa_required: true, password_hash: null },
    ]);
  });
});
