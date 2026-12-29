// Alarm "direktori backup tidak dapat dibaca" harus menyebut kode galat (dan uid untuk soal izin), tanpa path.
import { describe, expect, it, vi } from "vitest";

const gagal = vi.hoisted(() => ({ code: "EACCES" }));
vi.mock("node:fs", async (asli) => ({
  ...(await asli<typeof import("node:fs")>()),
  readdirSync: () => { throw Object.assign(new Error(`${gagal.code}: /rahasia/backup`), { code: gagal.code }); },
}));

describe("checkBackup saat direktori tidak terbaca", () => {
  it.each(["EACCES", "ENOENT", "ENOTDIR"])("%s", async (code) => {
    const { checkBackup } = await import("../../src/server/ops/checks");
    gagal.code = code;
    const r = checkBackup("/rahasia/backup", 26);
    const uid = code === "EACCES" ? `, uid proses ${process.getuid!()}` : "";
    expect(r).toMatchObject({ level: "alarm", detail: `direktori backup tidak dapat dibaca (${code}${uid})` });
  });
});
