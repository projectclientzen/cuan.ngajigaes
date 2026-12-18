// npm run ops:check — pemantauan worker dan sumber (Scalev, Meta, CRM, WooWa) langsung dari basis data. Hanya baca.
// Exit 0 = semua ok atau hanya peringatan; exit 2 = ada alarm. Jadwalkan tiap 5 menit dari cron/monitor di VPS.
//   OPS_JOB_LAG_MIN, OPS_INBOX_LAG_MIN, OPS_STUCK_MIN, OPS_META_STALE_MIN, OPS_SOURCE_SILENT_MIN, OPS_MESSAGE_STUCK_MIN, OPS_CRM_OVERDUE_MIN, OPS_JSON=1
import { Client } from "pg";
import { assertSafeDatabaseUrl, redactUrl, resolveDatabaseUrl } from "../src/server/db/url";
import { DEFAULT_THRESHOLDS, runChecks, type CheckThresholds } from "./lib/ops";

const n = (k: string, d: number) => (process.env[k] ? Number(process.env[k]) : d);

async function main() {
  const url = resolveDatabaseUrl();
  if (!url) throw new Error("DATABASE_URL belum diatur.");
  assertSafeDatabaseUrl(url);
  const t: CheckThresholds = {
    jobLagMin: n("OPS_JOB_LAG_MIN", DEFAULT_THRESHOLDS.jobLagMin),
    inboxLagMin: n("OPS_INBOX_LAG_MIN", DEFAULT_THRESHOLDS.inboxLagMin),
    stuckMin: n("OPS_STUCK_MIN", DEFAULT_THRESHOLDS.stuckMin),
    metaStaleMin: n("OPS_META_STALE_MIN", DEFAULT_THRESHOLDS.metaStaleMin),
    sourceSilentMin: n("OPS_SOURCE_SILENT_MIN", DEFAULT_THRESHOLDS.sourceSilentMin),
    messageStuckMin: n("OPS_MESSAGE_STUCK_MIN", DEFAULT_THRESHOLDS.messageStuckMin),
    crmOverdueMin: n("OPS_CRM_OVERDUE_MIN", DEFAULT_THRESHOLDS.crmOverdueMin),
  };
  const c = new Client({ connectionString: url, application_name: "ngajigaes-ops-check" });
  await c.connect();
  try {
    const items = await runChecks(c, t, process.env.OPS_NOW ? new Date(process.env.OPS_NOW) : new Date());
    if (process.env.OPS_JSON) console.log(JSON.stringify({ db: redactUrl(url), items }, null, 2));
    else {
      console.log(`ops:check ${redactUrl(url)}`);
      for (const i of items) console.log(`${i.level === "ok" ? "OK        " : i.level === "alarm" ? "ALARM     " : "PERINGATAN"}  [${i.area}] ${i.name}: ${i.detail}`);
    }
    process.exitCode = items.some((i) => i.level === "alarm") ? 2 : 0;
  } finally {
    await c.end();
  }
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
