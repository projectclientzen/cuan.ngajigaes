// Kunci ACAK khusus uji mode live, dibuat per proses uji dan tidak disimpan di repo.
// Mode live menolak rahasia lemah (karakter berulang, kata contoh), jadi fixture tes tidak boleh memakai "xxxx...".
import { randomBytes } from "node:crypto";

export const LIVE_SESSION_SECRET = randomBytes(36).toString("base64");
export const LIVE_MFA_KEY = randomBytes(32).toString("base64");
export const LIVE_IDENTITY_KEY = randomBytes(36).toString("base64");
