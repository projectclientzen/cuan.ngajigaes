// Resolver rahasia sisi server. Tabel hanya menyimpan REFERENSI (mis. connections.webhook_secret_ref),
// tidak pernah nilainya. Skema yang didukung:
//   env:NAMA_VARIABEL   nilai dari variabel lingkungan proses (huruf besar, angka, garis bawah)
//   local:nama-berkas   isi berkas di direktori rahasia lokal (NG_SECRETS_DIR, bawaan .pgdata/secrets)
//                       yang diabaikan git. Hanya untuk simulasi/uji.
// Nilai tidak pernah dicatat ke log atau pesan error.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

export class SecretRefError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SecretRefError";
  }
}

const ENV_RE = /^[A-Z][A-Z0-9_]{2,63}$/;
const LOCAL_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export function secretsDir(env: Record<string, string | undefined> = process.env, cwd = process.cwd()): string {
  return resolve(cwd, env.NG_SECRETS_DIR?.trim() || ".pgdata/secrets");
}

/** Periksa bentuk referensi tanpa membaca nilainya. */
export function parseSecretRef(ref: string): { scheme: "env" | "local"; name: string } {
  const i = ref.indexOf(":");
  const scheme = i > 0 ? ref.slice(0, i) : "";
  const name = i > 0 ? ref.slice(i + 1) : "";
  if (scheme === "env" && ENV_RE.test(name)) return { scheme, name };
  if (scheme === "local" && LOCAL_RE.test(name) && !name.includes("..")) return { scheme, name };
  throw new SecretRefError("Referensi rahasia tidak valid (gunakan env:NAMA atau local:nama).");
}

/** Nilai rahasia, atau null bila belum tersedia. Melempar SecretRefError bila bentuk referensi salah. */
export function resolveSecret(
  ref: string | null | undefined,
  env: Record<string, string | undefined> = process.env,
  cwd = process.cwd(),
): string | null {
  if (!ref) return null;
  const { scheme, name } = parseSecretRef(ref);
  let v: string | undefined;
  if (scheme === "env") v = env[name];
  else {
    const f = resolve(secretsDir(env, cwd), name);
    v = existsSync(f) ? readFileSync(f, "utf8") : undefined;
  }
  const t = v?.replace(/[\r\n]+$/, "");
  return t ? t : null;
}
