// Normalisasi nomor Indonesia ke E.164 (+62...). Dua format berbeda untuk nomor yang sama harus menghasilkan kunci yang sama
// (ERD 9: identitas dinormalisasi sebelum dibandingkan). Murni, tanpa efek samping.

/** Bentuk E.164 (+628...) atau null bila bukan nomor seluler Indonesia yang masuk akal. */
export function normalizePhoneId(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let d = raw.trim().replace(/[\s().-]/g, "");
  if (d.startsWith("+")) d = d.slice(1);
  if (!/^\d+$/.test(d)) return null;
  if (d.startsWith("00")) d = d.slice(2);
  if (d.startsWith("62")) d = d.slice(2);
  else if (d.startsWith("0")) d = d.slice(1);
  // "+62 0812..." adalah salah ketik yang umum
  if (d.startsWith("0")) d = d.slice(1);
  // Seluler Indonesia: 8xx + 7 sampai 11 digit
  if (!/^8\d{8,11}$/.test(d)) return null;
  return `+62${d}`;
}

/** +62 812-****-7890 untuk tampilan. Tidak pernah memuat seluruh nomor. */
export function maskPhone(e164: string | null | undefined): string {
  if (!e164) return "—";
  const d = e164.replace(/\D/g, "");
  if (d.length < 8) return "••••";
  return `+${d.slice(0, 2)} ${d.slice(2, 5)}-****-${d.slice(-4)}`;
}

const STOP_WORDS = ["stop", "berhenti", "unsub", "unsubscribe", "berhenti berlangganan", "hentikan"];

/** Kata kunci penghentian dari balasan pelanggan (PRD 12). Hanya kecocokan seluruh pesan, bukan bagian kalimat. */
export function isStopKeyword(text: string | null | undefined): boolean {
  if (!text) return false;
  const t = text.trim().toLowerCase().replace(/[.!\s]+$/g, "");
  return STOP_WORDS.includes(t);
}
