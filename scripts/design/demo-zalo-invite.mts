// The invitation to follow the center on Zalo (#137) in the throwaway demo database only. The clickable demo has
// no worker, so this runs the real steps once: the job `zalo.invites` files one invitation for each parent who is
// due (the shared seed records consent for its first students; one of those parents may be linked already), and the
// delivery job `message.deliver` runs with the fake channel, so each shows as "sent" with its stored text (the
// link's code is left out).
//
// Where to look: /staff/messages (type "Mời theo dõi Zalo"; the filtered view `?type=zalo_follow_invite` is saved as
// /staff/messages/type-zalo-follow-invite), the text on /staff/messages/:id, and the message's settings on
// /staff/settings/messages/zalo_follow_invite.
//
//   NODE_OPTIONS=--conditions=react-server pnpm exec tsx --env-file-if-exists=.env.local scripts/design/demo-zalo-invite.mts
//
// Safe to run again: a parent is invited once. Refuses a database that is not on localhost. Needs
// FEATURE_ZALO_LINKING=on. Generated seed data only.
import { createDb } from "../../src/db/client";
import { zaloInvitesTenant } from "../../src/jobs/zalo-invites";
import { createFakeQueueChannel } from "../../src/lib/messaging/queue/channels";
import { deliverMessage } from "../../src/lib/messaging/queue/deliver";
import type { JobSender } from "../../src/lib/messaging/queue/jobs";
import { SEED_TENANTS } from "../db/seed-data.mts";
import { CENTER } from "./lib.mts";

const dbUrl = process.env.DATABASE_URL;
let host = "";
try {
  host = new URL(dbUrl ?? "").hostname;
} catch {
  // Falls through to the refusal below.
}
if (!["localhost", "127.0.0.1", "[::1]", "::1"].includes(host)) throw new Error("demo-zalo-invite: DATABASE_URL must be a localhost database");

const { db, close } = createDb(dbUrl!, { max: 2 });
try {
  const tenant = SEED_TENANTS.find((t) => t.subdomain === CENTER)!;
  const pending: { messageId: string; after: Date }[] = [];
  const jobs: JobSender = {
    async sendDeliver(_tx, payload, startAfter) {
      pending.push({ messageId: payload.messageId, after: startAfter ?? new Date(0) });
    },
  };
  const channels = [createFakeQueueChannel("zalo"), createFakeQueueChannel("sms")];
  const { filed } = await zaloInvitesTenant(tenant.id, { channels, jobs, db });
  const outcomes: Record<string, number> = {};
  let clock = new Date();
  for (let guard = 0; pending.length > 0 && guard < 100; guard += 1) {
    const job = pending.shift()!;
    if (job.after.getTime() > clock.getTime()) clock = job.after;
    const outcome = await deliverMessage(
      { tenantId: tenant.id, messageId: job.messageId },
      { channels, jobs, db, now: () => clock, onUnexpectedError: (name) => console.warn(`  unexpected error in a delivery (${name})`) },
    );
    outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
  }
  console.log(`Zalo invitation demo data: ${filed} invitation(s) filed; delivery outcomes ${JSON.stringify(outcomes)}.`);
} finally {
  await close();
}
