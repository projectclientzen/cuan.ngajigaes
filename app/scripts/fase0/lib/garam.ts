// Garam penyamaran: rahasia lokal agar samaran tidak bisa dibalik dengan menebak nomor/nama.
// Urutan: --salt, env FASE0_SALT, berkas .fase0-salt (dibuat otomatis, diabaikan git, mode 0600). Jangan bagikan garam.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

export const BERKAS_GARAM = resolve(process.cwd(), ".fase0-salt");

export function ambilGaram(opsi?: string, env: Record<string, string | undefined> = process.env, berkas = BERKAS_GARAM): { salt: string; asal: string } {
  if (opsi && opsi.length >= 8) return { salt: opsi, asal: "opsi --salt" };
  if (opsi) throw new Error("--salt minimal 8 karakter.");
  const e = env.FASE0_SALT;
  if (e && e.length >= 8) return { salt: e, asal: "env FASE0_SALT" };
  if (existsSync(berkas)) {
    const s = readFileSync(berkas, "utf8").trim();
    if (s.length >= 8) return { salt: s, asal: ".fase0-salt" };
  }
  const baru = randomBytes(24).toString("hex");
  writeFileSync(berkas, baru + "\n", { mode: 0o600 });
  return { salt: baru, asal: ".fase0-salt (baru dibuat)" };
}
