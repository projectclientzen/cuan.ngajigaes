// H02 · Rekonsiliasi Meta Ads: masukkan expected_spend Ads Manager, tinjau matched/mismatch.
// Memeriksa: upsert satu baris per akun+rentang, selisih presisi desimal, status wajib cocok dengan selisih,
// isolasi toko, dan jejak audit. Tanpa jaringan. Pola sama dengan meta-sinkron.test.ts (cloneMeta + newAccount).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";

import { createMetaReconciliationSource } from "@/server/meta/reconcile";
import { runDailySync } from "@/server/meta/sync";
import { FakeMetaSource } from "@/server/meta/source";
import type { AuthContext } from "@/server/auth";
import { UNRESTRICTED } from "@/server/auth-grants";
import { cloneMeta, deps, newAccount, row, type MetaCtx } from "./meta-helpers";

const NOW = "2026-12-15T10:00:00+07:00";
let ctx: MetaCtx;
let pool: Pool;
let ownerId: string;
let storeUuid: string;
let accountExt: string;

/** Konteks akses minimal (pemilik) untuk toko rekonsiliasi. */
function ownerCtx(store: string): AuthContext {
  return {
    user: { id: ownerId, login: "owner@ngajigaes.test", name: "Pemilik", initials: "P", role: "owner", roles: ["owner"] },
    role: "owner",
    storeId: "store-demo",
    storeUuid: store,
    grants: UNRESTRICTED,
    permissions: ["ads.read", "finance.read", "settings.write"],
    simulation: false,
    sessionId: null,
    mfaVerifiedAt: null,
  } as unknown as AuthContext;
}

/** Sumber rekonsiliasi yang membaca/menulis pool DB sementara tes ini (bukan pool singleton aplikasi). */
function reconSource() {
  return createMetaReconciliationSource({ db: () => ctx.pool });
}

describe("rekonsiliasi Meta (H02)", () => {
  beforeAll(async () => {
    ctx = await cloneMeta();
    pool = ctx.pool;
    ownerId = (await pool.query<{ id: string }>("select id::text from users where login = 'owner@ngajigaes.test'")).rows[0]!.id;

    // Akun iklan sintetis di toko terisolasi + sinkron harian nyata (jalur sama dengan produksi) agar actual_spend terisi.
    const src = new FakeMetaSource();
    const acc = await newAccount(pool, src);
    storeUuid = acc.storeUuid;
    accountExt = acc.ext;
    src.putDaily(accountExt, [
      row("120000101", "2026-12-13", "100000"),
      row("120000101", "2026-12-14", "150000"),
      row("120000102", "2026-12-14", "50.5"),
    ]);
    const s = await runDailySync(pool, deps(src, NOW), { accountId: acc.accountId, kind: "manual", since: "2026-12-13", until: "2026-12-14" });
    expect(s.status).toBe("published");
  });

  afterAll(async () => {
    await ctx.drop();
  });

  it("menyimpan expected_spend dan menghitung selisih presisi desimal", async () => {
    const src = reconSource();
    // actual = 100000 + 150000 + 50.5 = 250050.5
    const r = await src.create(ownerCtx(storeUuid), {
      kind: "upsert", account_ext: accountExt, from: "2026-12-13", to: "2026-12-14", expected_spend: "250000.5", evidence_ref: "ads-manager-13-14-des.csv",
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.row.expected_spend).toBe("250000.5");
    expect(r.row.actual_spend).toBe("250050.5");
    expect(r.row.difference).toBe("50");
    expect(r.row.status).toBe("pending_review");
    expect(r.row.discrepancies).toBe(1);
  });

  it("upsert ulang rentang yang sama memperbarui baris, bukan menumpuk", async () => {
    const src = reconSource();
    const a = await src.create(ownerCtx(storeUuid), {
      kind: "upsert", account_ext: accountExt, from: "2026-12-13", to: "2026-12-14", expected_spend: "250050.5", evidence_ref: "ads-manager-v2.csv",
    });
    expect(a.ok).toBe(true);
    if (!a.ok) return;
    expect(a.created).toBe(false);
    expect(a.row.difference).toBe("0");
    const cnt = await pool.query<{ n: string }>("select count(*)::text n from ad_reconciliations");
    expect(cnt.rows[0]!.n).toBe("1");
  });

  it("matched ditolak bila masih ada selisih; mismatch wajib berpenjelasan", async () => {
    const src = reconSource();
    // kembalikan ke selisih 50
    await src.create(ownerCtx(storeUuid), { kind: "upsert", account_ext: accountExt, from: "2026-12-13", to: "2026-12-14", expected_spend: "250000.5", evidence_ref: "x.csv" });
    const list = await src.list(ownerCtx(storeUuid), { from: "2026-12-13", to: "2026-12-14", offset: 0, limit: 10 });
    expect(list.total).toBe(1);
    const id = list.rows[0]!.id;

    const badMatch = await src.create(ownerCtx(storeUuid), { kind: "review", id, outcome: "matched", explanation: "" });
    expect(badMatch.ok).toBe(false);
    if (badMatch.ok) return;
    expect(badMatch.code).toBe("UNEXPLAINED_MISMATCH");

    const badMismatch = await src.create(ownerCtx(storeUuid), { kind: "review", id, outcome: "mismatch", explanation: "" });
    expect(badMismatch.ok).toBe(false);

    const ok = await src.create(ownerCtx(storeUuid), { kind: "review", id, outcome: "mismatch", explanation: "Selisih Rp50 karena pembulatan impor Ads Manager." });
    expect(ok.ok).toBe(true);
    if (!ok.ok) return;
    expect(ok.row.status).toBe("mismatch");
    expect(ok.row.reviewer).not.toBeNull();
  });

  it("review kedua ditolak (sudah ditinjau)", async () => {
    const src = reconSource();
    const list = await src.list(ownerCtx(storeUuid), { from: "2026-12-13", to: "2026-12-14", offset: 0, limit: 10 });
    const id = list.rows[0]!.id;
    const again = await src.create(ownerCtx(storeUuid), { kind: "review", id, outcome: "mismatch", explanation: "lagi" });
    expect(again.ok).toBe(false);
    if (again.ok) return;
    expect(again.code).toBe("NOT_PENDING");
  });

  it("akun di luar cakupan toko ditolak; toko lain tidak melihat barisnya", async () => {
    const src = reconSource();
    const bad = await src.create(ownerCtx(storeUuid), { kind: "upsert", account_ext: "9999999999", from: "2026-12-13", to: "2026-12-14", expected_spend: "1", evidence_ref: "x.csv" });
    expect(bad.ok).toBe(false);
    if (bad.ok) return;
    expect(bad.code).toBe("ACCOUNT_NOT_FOUND");

    // toko demo (seed) tidak punya akun iklan yang sama → baris rekonsiliasi toko ini tidak terlihat
    const listOther = await src.list(ownerCtx(ctx.demo.storeUuid), { from: "2026-12-13", to: "2026-12-14", offset: 0, limit: 10 });
    expect(listOther.rows).toEqual([]);
  });

  it("jejak audit tercatat", async () => {
    const a = await pool.query("select count(*)::int n from audit_log where action like 'meta.reconcile.%'");
    expect(a.rows[0]!.n).toBeGreaterThanOrEqual(3);
  });
});
