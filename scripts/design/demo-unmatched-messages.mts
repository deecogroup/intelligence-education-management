// Demo-only incoming Zalo messages from senders linked to no parent (#135), so the owner's list
// /staff/messages/unmatched shows a few (with the shared seed's one). Stored with the webhook's own function (storeInboundMessage); the
// sender ids are made up and never shown. One message is marked handled. Safe to run again. Refuses a database
// that is not on localhost. Throwaway demo database only.
//
//   NODE_OPTIONS=--conditions=react-server pnpm exec tsx --env-file-if-exists=.env.local scripts/design/demo-unmatched-messages.mts
import { sql } from "drizzle-orm";
import { createDb } from "../../src/db/client";
import { withTenant } from "../../src/db/tenant";
import { storeInboundMessage, storeSharedPhone } from "../../src/lib/messaging/inbound/store";
import type { IncomingContent } from "../../src/lib/messaging/inbound/zalo-event";
import { SEED_TENANTS } from "../db/seed-data.mts";
import { CENTER } from "./lib.mts";

const dbUrl = process.env.DATABASE_URL;
let host = "";
try {
  host = new URL(dbUrl ?? "").hostname;
} catch {
  // Falls through to the refusal below.
}
if (!["localhost", "127.0.0.1", "[::1]", "::1"].includes(host)) throw new Error("demo-unmatched-messages: DATABASE_URL must be a localhost database");

const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000);
const MESSAGES: { key: string; hours: number; content: IncomingContent }[] = [
  { key: "1", hours: 30, content: { type: "text", text: "Trung tâm cho mình hỏi lịch khai giảng lớp mới ạ. (tin nhắn mẫu)" } },
  { key: "2", hours: 7, content: { type: "text", text: "Hôm nay bé Mẫu xin nghỉ học vì bị sốt. (tin nhắn mẫu)" } },
  { key: "3", hours: 4, content: { type: "unsupported", event: "user_send_image", caption: null } },
];

const { db, close } = createDb(dbUrl!, { max: 2 });
try {
  const tenant = SEED_TENANTS.find((t) => t.subdomain === CENTER)!;
  let stored = 0;
  for (const m of MESSAGES) {
    const result = await storeInboundMessage(
      tenant.id,
      { externalId: `demo-unmatched-${m.key}`, senderId: `sim-demo-unmatched-${m.key}`, sentAt: hoursAgo(m.hours), content: m.content },
      db,
    );
    if (result.outcome === "stored") stored += 1;
  }
  // A shared phone number that matches no parent (fake 0100 range).
  const shared = await storeSharedPhone(
    tenant.id,
    { externalId: "demo-unmatched-contact", senderId: "sim-demo-unmatched-contact", sentAt: hoursAgo(2), phone: "0100999001" },
    { proven: false },
    db,
  );
  if (shared.outcome === "stored") stored += 1;
  const owner = tenant.users.find((u) => u.role === "owner")!;
  const ctx = { tenantId: tenant.id, userId: owner.id, role: "owner" as const, branchIds: tenant.branches.map((b) => b.id) };
  await withTenant(
    ctx,
    async (tx) => {
      await tx.execute(sql`update inbound_message set status = 'dismissed' where tenant_id = ${tenant.id} and channel = 'zalo' and external_id = 'demo-unmatched-1'`);
    },
    db,
  );
  console.log(`Unmatched messages demo data: ${stored} message(s) stored.`);
} finally {
  await close();
}
