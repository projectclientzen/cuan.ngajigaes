import { requirePermission } from "@/server/auth";
import { checkMutation } from "@/server/auth-http";
import { sendTestAlert } from "@/server/alerts/service";

/** Kirim satu pesan uji ke Telegram (hanya live). settings.write butuh MFA segar. */
export async function POST(req: Request) {
  const bad = checkMutation(req);
  if (bad) return bad;
  const a = await requirePermission("settings.write", req);
  if (!a.ok) return a.response;
  return sendTestAlert(a.ctx);
}
