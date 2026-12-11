// The platform operator's tool for active-student usage (issue #182, architecture.md §4). Run with
// database access through the deploy environment (DATABASE_URL, the app role):
//   pnpm usage report --months 12                          CSV to stdout, per center, branch and month
//   pnpm usage recalculate --month YYYY-MM [--tenant id]   queues the usage.recalculate job (no direct writes)
// Reads as each center's `system` actor (no cross-tenant path, ADR 0006 amendment). Not part of the worker image.
import { PgBoss } from "pg-boss";
import { listPlatformUsage, usageCsv } from "../src/features/usage/platform";
import { appBossOptions } from "../src/lib/messaging/queue/jobs";
import { USAGE_RECALCULATE_QUEUE, usageRecalculatePayloadSchema } from "../src/lib/messaging/queue/queues";
import { parseUsageArgs, USAGE_HELP, UsageUsageError } from "./usage-args.mts";

let parsed;
try {
  parsed = parseUsageArgs(process.argv.slice(2));
} catch (e) {
  if (!(e instanceof UsageUsageError)) throw e;
  console.error(`${e.message}\n\n${USAGE_HELP}`);
  process.exit(2);
}

if (parsed.command === "report") {
  process.stdout.write(usageCsv(await listPlatformUsage(parsed.months)));
  process.exit(0);
}

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set");
  process.exit(2);
}
const boss = new PgBoss({ ...appBossOptions(url), supervise: false, schedule: false, registerInstance: false, max: 1 });
boss.on("error", (e: Error) => console.error(`pg-boss: ${e.name}`));
await boss.start();
try {
  // Ids and a month only (the payload is stored in pg-boss tables, which have no row-level security).
  const payload = usageRecalculatePayloadSchema.parse({ month: parsed.month, tenantId: parsed.tenantId });
  const id = await boss.send(USAGE_RECALCULATE_QUEUE, payload);
  console.log(id ? `queued usage.recalculate ${payload.month} (${payload.tenantId ?? "every active center"}), job ${id}` : "not queued");
} finally {
  await boss.stop({ graceful: true, timeout: 5000 });
}
