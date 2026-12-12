// Demo-only overdue escalation (#119), in the throwaway demo database only. The clickable demo has no
// worker, so nothing would run the daily overdue job. This runs the real job once for the demo center
// (syncOverdueTenant, src/jobs/overdue-sync.ts): it opens the follow-up tasks of the seed's overdue
// enrolments and escalates the ones overdue for the escalation days (default 7) to the branch manager
// (else the owner), writing the bell notification the owner sees on /staff/notifications.
//
//   pnpm exec tsx --env-file-if-exists=.env.local scripts/design/demo-overdue-escalation.mts
//
// Safe to run again (a second run changes nothing). Refuses a database that is not on localhost.
// Generated seed data only.
import { syncOverdueTenant } from "../../src/jobs/overdue-sync";
import { SEED_TENANTS } from "../db/seed-data.mts";
import { CENTER } from "./lib.mts";

let host = "";
try {
  host = new URL(process.env.DATABASE_URL ?? "").hostname;
} catch {
  // Falls through to the refusal below.
}
if (!["localhost", "127.0.0.1", "[::1]", "::1"].includes(host)) throw new Error("demo-overdue-escalation: DATABASE_URL must be a localhost database");

const tenant = SEED_TENANTS.find((t) => t.subdomain === CENTER)!;
const r = await syncOverdueTenant(tenant.id);
console.log(`demo-overdue-escalation: ${r.created} task(s) opened, ${r.closed} closed, ${r.escalated} escalated`);
process.exit(0);
