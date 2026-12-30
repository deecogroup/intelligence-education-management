// The owner's list of incoming messages that matched no parent (issue #135, ADR 0028 §9), through the service
// as the APP role: who may read and dismiss, tenant isolation, paging, the audit entries. Every case is rolled back.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import { STAFF_ROLES } from "@/db/schema";
import { setRequestContext } from "@/db/tenant";
import { dismissUnmatchedMessage, listUnmatchedMessages } from "@/features/unmatched-messages/service";
import { storeInboundMessage, storeSharedPhone } from "@/lib/messaging/inbound/store";
import { generateLinkCode } from "@/lib/messaging/zalo-link/code";
import { ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
type SeedTenant = (typeof SEED_TENANTS)[number];
const system = (t: SeedTenant): RequestContext => ({ actorType: "system", tenantId: t.id, userId: null, role: null, branchIds: t.branches.map((b) => b.id) });
const staff = (role: (typeof STAFF_ROLES)[number], t: SeedTenant = A) => ({
  tenantId: t.id,
  userId: t.users.find((u) => u.role === role)!.id,
  role,
  branchIds: t.branches.map((b) => b.id),
});

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function scenario(fn: (tx: Tx) => Promise<void>): Promise<void> {
  await app.db
    .transaction(async (tx) => {
      await fn(tx);
      throw new Rollback();
    })
    .catch((e: unknown) => {
      if (!(e instanceof Rollback)) throw e;
    });
}
async function store(tx: Tx, t: SeedTenant, at: string, guardianId: string | null = null, body = "Xin chào"): Promise<string> {
  await setRequestContext(tx, system(t));
  const external = randomUUID();
  const [row] = (await tx.execute(sql`
    insert into inbound_message (tenant_id, channel, external_id, sender_zalo_user_id, matched_guardian_id, body, received_at, status)
    values (${t.id}, 'zalo', ${external}, ${`sim-${external}`}, ${guardianId}, ${body}, ${at}, 'needs_review')
    returning id`)) as unknown as { id: string }[];
  return row.id;
}
const as = async (tx: Tx, c: PermissionContext) => setRequestContext(tx, { ...c, branchIds: [...c.branchIds] });
const audits = async (tx: Tx) =>
  (await tx.execute(sql`select action, entity_id, data as metadata from audit_log
    where action like 'inbound_message.%' and occurred_at >= now() order by action`)) as unknown as { action: string; entity_id: string; metadata: unknown }[];

describe("unmatched incoming messages (#135)", () => {
  it("lists the center's own unmatched messages newest first, without the sender, and audits the view", () =>
    scenario(async (tx) => {
      const older = await store(tx, A, "2090-01-01T01:00:00Z");
      const newer = await store(tx, A, "2090-01-02T01:00:00Z");
      const matched = await store(tx, A, "2090-01-03T01:00:00Z", A.records.studentGuardians[0].guardianId);
      const other = await store(tx, B, "2090-01-04T01:00:00Z");
      const ctx = staff("owner");
      await as(tx, ctx);
      const first = await listUnmatchedMessages(ctx, null, { tx }, 1);
      expect(first.rows.map((r) => r.id)).toEqual([newer]);
      expect(JSON.stringify(first.rows)).not.toContain("sim-");
      const next = await listUnmatchedMessages(ctx, first.nextCursor, { tx });
      expect(next.rows.map((r) => r.id)[0]).toBe(older);
      expect([...first.rows, ...next.rows].map((r) => r.id)).not.toContain(matched);
      expect([...first.rows, ...next.rows].map((r) => r.id)).not.toContain(other);
      const entries = await audits(tx);
      expect(entries).toHaveLength(2);
      expect(entries[0]).toMatchObject({ action: "inbound_message.list_viewed", metadata: { rows: 1 } });
    }));

  it("returns a shared phone and a failed link code by outcome, with the number only for a shared phone", () =>
    scenario(async (tx) => {
      const rows = [
        { kind: "contact", outcome: "no_match", phone: "0100999001" },
        { kind: "contact", outcome: "ambiguous", phone: "0100999002" },
        { kind: "contact", outcome: "already_linked", phone: "0100999003" },
        { kind: "contact", outcome: "unproven", phone: "0100999004" },
        { kind: "contact", outcome: "invalid_phone", phone: null },
        { kind: "link_code", outcome: "expired", phone: null },
        { kind: "link_code", outcome: "used", phone: null },
        { kind: "link_code", outcome: "unknown", phone: null },
      ];
      await setRequestContext(tx, system(A));
      for (const [i, r] of rows.entries()) {
        const external = randomUUID();
        await tx.execute(sql`
          insert into inbound_message (tenant_id, channel, external_id, sender_zalo_user_id, sender_phone, payload, received_at, status)
          values (${A.id}, 'zalo', ${external}, ${`sim-${external}`}, ${r.phone},
                  ${JSON.stringify({ kind: r.kind, outcome: r.outcome })}::text::jsonb, ${`2095-01-01T0${i}:00:00Z`}, 'needs_review')`);
      }
      const ctx = staff("owner");
      await as(tx, ctx);
      const page = await listUnmatchedMessages(ctx, null, { tx }, rows.length);
      expect(page.rows.map((r) => r.content).reverse()).toEqual(
        rows.map((r) =>
          r.kind === "contact" ? { kind: "contact", outcome: r.outcome, phone: r.phone } : { kind: "linkCode", outcome: r.outcome },
        ),
      );
      expect(JSON.stringify(page.rows)).not.toContain("sim-");
    }));

  // What the linking of #137 stores, read back by this list: ADR 0029 §2 and §3.
  it("shows what the webhook keeps of link codes and shared phones, never a code or a Zalo id", () =>
    scenario(async (tx) => {
      const db = tx as unknown as Db;
      const live = generateLinkCode();
      const senderId = "sim-list137";
      const sent = (text: string) => ({ externalId: randomUUID(), senderId, sentAt: null, content: { type: "text" as const, text } });
      await storeInboundMessage(A.id, sent(generateLinkCode()), db, { linking: true });
      await storeInboundMessage(A.id, sent(`Mã là ${live.toLowerCase().replaceAll("-", " ")}`), db, { linking: true });
      await storeInboundMessage(A.id, { ...sent(""), content: { type: "unsupported", event: "user_send_image", caption: live } }, db, { linking: true });
      await storeInboundMessage(A.id, sent(live), db, { linking: false });
      await storeSharedPhone(A.id, { externalId: randomUUID(), senderId, sentAt: null, phone: "0100999001" }, { proven: true }, db);
      const ctx = staff("owner");
      await as(tx, ctx);
      const page = await listUnmatchedMessages(ctx, null, { tx }, 5);
      expect(page.rows.map((r) => r.content)).toEqual(
        expect.arrayContaining([
          { kind: "linkCode", outcome: "unknown" },
          { kind: "text", text: "Mã là ***" },
          { kind: "unsupported", caption: "***" },
          { kind: "text", text: "***" },
          { kind: "contact", outcome: "no_match", phone: "0100999001" },
        ]),
      );
      const shown = JSON.stringify(page).toUpperCase();
      expect(shown).not.toContain(live.slice(3, 7));
      expect(shown).not.toContain("SIM-");
    }));

  it("lets the owner mark a message handled once, never a matched one or another center's", () =>
    scenario(async (tx) => {
      const mine = await store(tx, A, "2090-01-01T01:00:00Z");
      const matched = await store(tx, A, "2090-01-02T01:00:00Z", A.records.studentGuardians[0].guardianId);
      const other = await store(tx, B, "2090-01-03T01:00:00Z");
      const ctx = staff("owner");
      await as(tx, ctx);
      expect(await dismissUnmatchedMessage({ tx }, ctx, { id: other })).toEqual({ ok: true, data: { done: false } });
      expect(await dismissUnmatchedMessage({ tx }, ctx, { id: matched })).toEqual({ ok: true, data: { done: false } });
      expect(await dismissUnmatchedMessage({ tx }, ctx, { id: mine })).toEqual({ ok: true, data: { done: true } });
      expect(await dismissUnmatchedMessage({ tx }, ctx, { id: mine })).toEqual({ ok: true, data: { done: false } });
      const [row] = (await tx.execute(sql`select status, reviewed_by from inbound_message where id = ${mine}`)) as unknown as { status: string; reviewed_by: string }[];
      expect(row).toEqual({ status: "dismissed", reviewed_by: ctx.userId });
      expect(await audits(tx)).toEqual([{ action: "inbound_message.reviewed", entity_id: mine, metadata: { status: "dismissed" } }]);
      await setRequestContext(tx, system(B));
      const [theirs] = (await tx.execute(sql`select status from inbound_message where id = ${other}`)) as unknown as { status: string }[];
      expect(theirs.status).toBe("needs_review");
    }));

  it("refuses every other role, in the service and in the database", () =>
    scenario(async (tx) => {
      const id = await store(tx, A, "2090-01-01T01:00:00Z");
      for (const role of STAFF_ROLES.filter((r) => r !== "owner" && A.users.some((u) => u.role === r))) {
        const ctx = staff(role);
        await as(tx, ctx);
        await expect(listUnmatchedMessages(ctx, null, { tx }), role).rejects.toBeInstanceOf(ForbiddenError);
        await expect(dismissUnmatchedMessage({ tx }, ctx, { id }), role).rejects.toBeInstanceOf(ForbiddenError);
        expect(await tx.execute(sql`select 1 from inbound_message where id = ${id}`), role).toHaveLength(0);
        expect(await tx.execute(sql`update inbound_message set status = 'dismissed' where id = ${id} returning 1`), role).toHaveLength(0);
      }
    }));
});
