// Linking families to Zalo (issue #137, migration 0187, ADR 0029) as the APP role, through the contract in
// src/lib/messaging/zalo-link: codes, shared phones, what ends a link, who may see and do what, tenant and
// branch isolation, invitations, and the rollback. Every case is rolled back.
import { randomInt, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { anonymousContext, type RequestContext } from "@/db/context";
import { STAFF_ROLES, type StaffRole } from "@/db/schema";
import { setRequestContext } from "@/db/tenant";
import type { Result } from "@/lib/errors";
import { writeAudit } from "@/lib/audit/write";
import { generateLinkCode, hashLinkCode } from "@/lib/messaging/zalo-link/code";
import {
  createInviteLinkCode,
  createStaffLinkCode,
  deleteOldLinkCodes,
  getGuardianZaloStatus,
  getLinkCodeState,
  getZaloAccountId,
  isZaloInviteObsolete,
  linkSharedPhone,
  listZaloInvitesDue,
  recordFollowEvent,
  redeemLinkCode,
  removeZaloLinks,
} from "@/lib/messaging/zalo-link/links";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { REAPPLY_0187, ROLLBACK_0187 } from "./rollback-0187";
import { REAPPLY_0189, ROLLBACK_0189 } from "./rollback-0189";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
type SeedTenant = (typeof SEED_TENANTS)[number];
const system = (t: SeedTenant = A): RequestContext => ({ actorType: "system", tenantId: t.id, userId: null, role: null, branchIds: t.branches.map((b) => b.id) });
const staff = (role: StaffRole, branchIds?: string[], t: SeedTenant = A): RequestContext => ({
  tenantId: t.id,
  userId: t.users.find((u) => u.role === role)!.id,
  role,
  branchIds: branchIds ?? t.branches.map((b) => b.id),
});
const WRITERS: StaffRole[] = ["owner", "branch_manager", "sales"];

let app: { db: Db; close: () => Promise<void> };
let owner: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
  owner = createDb(process.env.DATABASE_OWNER_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
  await owner?.close();
});

async function rows<T>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
class Rollback extends Error {}
async function scenario(fn: (tx: Tx) => Promise<void>, db: Db = app.db): Promise<void> {
  await db
    .transaction(async (tx) => {
      await fn(tx);
      throw new Rollback();
    })
    .catch((e: unknown) => {
      if (!(e instanceof Rollback)) throw e;
    });
}
async function as<T>(tx: Tx, ctx: RequestContext, fn: () => Promise<T>): Promise<T> {
  await setRequestContext(tx, ctx);
  return fn();
}
/** The Postgres error code of a call in a savepoint, or null when it passed. */
async function code(tx: Tx, fn: (sp: Tx) => Promise<unknown>): Promise<string | null> {
  try {
    await tx.transaction((sp) => fn(sp as Tx));
    return null;
  } catch (e) {
    return String((e as { cause?: { code?: string } }).cause?.code);
  }
}

const phone = () => `0000${randomInt(100_000, 999_999)}`;
type Family = { studentId: string; guardianId: string; phone: string };
/** A new child with one parent, made by the owner. */
async function family(tx: Tx, o: { branchId?: string; recipient?: string; guardianId?: string } = {}): Promise<Family> {
  await setRequestContext(tx, staff("owner"));
  const f = { studentId: randomUUID(), guardianId: o.guardianId ?? randomUUID(), phone: phone() };
  await tx.execute(sql`insert into student (id, tenant_id, branch_id, student_code, status, full_name, message_recipient)
    values (${f.studentId}, ${A.id}, ${o.branchId ?? B1}, ${`T187-${f.studentId.slice(0, 8)}`}, 'enrolled', 'Học viên (FAKE)', ${o.recipient ?? "parent"})`);
  if (!o.guardianId) await tx.execute(sql`insert into guardian (id, tenant_id, full_name, phone) values (${f.guardianId}, ${A.id}, 'Phụ huynh (FAKE)', ${f.phone})`);
  await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship) values (${A.id}, ${f.studentId}, ${f.guardianId}, 'mother')`);
  return f;
}
/** The data of an answer that must be ok. */
async function made<T>(answer: Promise<Result<T>>): Promise<T> {
  const r = await answer;
  if (!r.ok) throw new Error(`refused: ${r.error.code}`);
  return r.data;
}
const refused = (errorCode: string) => ({ ok: false, error: { code: errorCode } });
const staffCode = (tx: Tx, f: Family) => as(tx, staff("sales"), () => made(createStaffLinkCode(tx, f)));
const redeem = (tx: Tx, c: string, zaloUserId: string) => as(tx, system(), () => redeemLinkCode(tx, { code: c, zaloUserId }));
const linksOf = (tx: Tx, guardianId: string) =>
  as(tx, system(), () => rows<{ u: string; source: string }>(tx, sql`select external_user_id as u, source from guardian_channel_link where guardian_id = ${guardianId} order by 1`));
const statusOf = (tx: Tx, f: Family) => as(tx, staff("accountant"), async () => (await getGuardianZaloStatus(tx, f.studentId))[0]?.state);
const audits = (tx: Tx, guardianId: string) =>
  as(tx, staff("owner"), () => rows<{ action: string; actor: string; data: unknown }>(tx, sql`select action, actor_type as actor, data from audit_log where entity_id = ${guardianId} order by id`));
const consent = (tx: Tx, studentId: string, decision: "granted" | "withdrawn", ageHours = 0) =>
  as(tx, staff("owner"), () =>
    tx.execute(sql`insert into consent_record (tenant_id, student_id, scope, decision, source, note, recorded_by_user_id, occurred_at)
      values (${A.id}, ${studentId}, 'messages', ${decision}, 'staff', 'Ghi chú (FAKE)', ${staff("owner").userId}, now() - make_interval(hours => ${ageHours}))`),
  );
async function invite(tx: Tx, f: Family): Promise<string> {
  const [m] = await as(tx, system(), () =>
    rows<{ id: string }>(tx, sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, guardian_id, related_type, related_id)
      values (${A.id}, ${B1}, 'zalo_follow_invite', 'guardian', ${f.studentId}, ${f.guardianId}, 'student', ${f.studentId}) returning id`),
  );
  return m.id;
}
const inviteCode = async (tx: Tx, f: Family) => {
  const id = await invite(tx, f);
  return (await createInviteLinkCode(tx, { messageId: id, phone: f.phone }))!.code;
};

describe("a code from staff", () => {
  it("links the person who sends it once, and answers a repeated delivery without a second entry", () =>
    scenario(async (tx) => {
      const f = await family(tx);
      expect(await statusOf(tx, f)).toBe("none");
      const c = await staffCode(tx, f);
      expect(c.expiresAt.getTime() - Date.now()).toBeGreaterThan(23.9 * 3_600_000);
      const state = () => as(tx, staff("sales"), () => getLinkCodeState(tx, c.codeId));
      expect(await state()).toBe("waiting");
      expect(await redeem(tx, c.code, "z1")).toEqual({ outcome: "linked", guardianId: f.guardianId, isNew: true });
      expect(await redeem(tx, c.code, "z1")).toEqual({ outcome: "linked", guardianId: f.guardianId, isNew: false });
      expect(await redeem(tx, c.code, "z2")).toEqual({ outcome: "used" });
      expect(await redeem(tx, generateLinkCode(), "z2")).toEqual({ outcome: "unknown" });
      expect(await state()).toBe("linked");
      expect(await linksOf(tx, f.guardianId)).toEqual([{ u: "z1", source: "staff_code" }]);
      expect(await statusOf(tx, f)).toBe("linked");
      expect(await audits(tx, f.guardianId)).toEqual([
        { action: "guardian.link_code_created", actor: "user", data: { channel: "zalo" } },
        { action: "guardian.channel_linked", actor: "system", data: { channel: "zalo", via: "staff_code" } },
      ]);
    }));

  it("does not move a person who is linked to another parent; the code is used up", () =>
    scenario(async (tx) => {
      const [f, g] = [await family(tx), await family(tx)];
      await redeem(tx, (await staffCode(tx, f)).code, "z1");
      const c = await staffCode(tx, g);
      expect(await redeem(tx, c.code, "z1")).toEqual({ outcome: "already_linked" });
      expect(await redeem(tx, c.code, "z1")).toEqual({ outcome: "already_linked" });
      expect(await redeem(tx, c.code, "z9")).toEqual({ outcome: "used" });
      expect(await as(tx, staff("sales"), () => getLinkCodeState(tx, c.codeId))).toBe("already_linked");
      expect(await linksOf(tx, g.guardianId)).toEqual([]);
      expect(await linksOf(tx, f.guardianId)).toHaveLength(1);
    }));

  it("ends the parent's earlier unused staff code, and no other one; an expired code does not link", () =>
    scenario(async (tx) => {
      const [f, g] = [await family(tx), await family(tx)];
      const first = await staffCode(tx, f);
      const other = await staffCode(tx, g);
      const invitation = await inviteCode(tx, f);
      const second = await staffCode(tx, f);
      expect(await redeem(tx, first.code, "z1")).toEqual({ outcome: "expired" });
      expect(await as(tx, staff("sales"), () => getLinkCodeState(tx, first.codeId))).toBe("expired");
      for (const [c, z] of [[other.code, "z2"], [invitation, "z3"], [second.code, "z4"]]) expect((await redeem(tx, c, z)).outcome).toBe("linked");
    }));

  it("names the parent on that person's earlier messages; texts keep needs_review, waiting codes and numbers are done", () =>
    scenario(async (tx) => {
      const f = await family(tx);
      await setRequestContext(tx, system());
      for (const [id, z, body, payload] of [
        ["m-text", "z1", "Xin chào (mẫu)", null],
        ["m-contact", "z1", null, { kind: "contact", outcome: "no_match" }],
        ["m-code", "z1", null, { kind: "link_code", outcome: "expired" }],
        ["m-other", "z2", "Người khác (mẫu)", null],
      ] as const) {
        await tx.execute(sql`insert into inbound_message (tenant_id, channel, external_id, sender_zalo_user_id, body, payload, received_at, status)
          values (${A.id}, 'zalo', ${id}, ${z}, ${body}, ${payload ? JSON.stringify(payload) : null}::jsonb, now(), 'needs_review')`);
      }
      await redeem(tx, (await staffCode(tx, f)).code, "z1");
      await setRequestContext(tx, system());
      expect(await rows(tx, sql`select external_id as id, matched_guardian_id as g, status, version as v from inbound_message where external_id like 'm-%' order by 1`)).toEqual([
        { id: "m-code", g: f.guardianId, status: "processed", v: 2 },
        { id: "m-contact", g: f.guardianId, status: "processed", v: 2 },
        { id: "m-other", g: null, status: "needs_review", v: 1 },
        { id: "m-text", g: f.guardianId, status: "needs_review", v: 2 },
      ]);
    }));
});

describe("a shared phone number", () => {
  const share = (tx: Tx, p: string, zaloUserId: string, proven = true) => as(tx, system(), () => linkSharedPhone(tx, { phone: p, zaloUserId, proven }));

  it("links only a proven number of exactly one parent, for a person who is nobody else's", () =>
    scenario(async (tx) => {
      const [f, g] = [await family(tx), await family(tx)];
      expect(await share(tx, phone(), "z1")).toEqual({ outcome: "no_match" });
      expect(await share(tx, f.phone, "z1", false)).toEqual({ outcome: "unproven" });
      expect(await linksOf(tx, f.guardianId)).toEqual([]);
      expect(await share(tx, f.phone, "z1")).toEqual({ outcome: "linked", guardianId: f.guardianId, isNew: true });
      expect(await share(tx, f.phone, "z1", false)).toEqual({ outcome: "linked", guardianId: f.guardianId, isNew: false });
      expect(await share(tx, g.phone, "z1")).toEqual({ outcome: "already_linked" });
      expect(await linksOf(tx, f.guardianId)).toEqual([{ u: "z1", source: "shared_phone" }]);
      expect((await audits(tx, f.guardianId)).map((a) => a.data)).toEqual([{ channel: "zalo", via: "shared_phone" }]);
    }));

  it("never matches a parent of another center", () =>
    scenario(async (tx) => {
      await setRequestContext(tx, staff("owner", undefined, B));
      const [{ phone: p }] = await rows<{ phone: string }>(
        tx,
        sql`select phone from guardian where phone is not null and phone <> all(${sql.raw(`array['${A.records.guardians.map((g) => g.phone).join("','")}']`)}) limit 1`,
      );
      expect(await share(tx, p, "z1")).toEqual({ outcome: "no_match" });
    }));

  it("links nobody when two parents had the number (only possible without the database rule)", () =>
    scenario(async (tx) => {
      await tx.execute(sql`alter table guardian drop constraint guardian_tenant_phone_key`);
      const [f, g] = [await family(tx), await family(tx)];
      await tx.execute(sql`update guardian set phone = ${f.phone} where id = ${g.guardianId}`);
      expect(await share(tx, f.phone, "z1")).toEqual({ outcome: "ambiguous" });
    }, owner.db));
});

describe("what ends or keeps a link", () => {
  const setPhone = (tx: Tx, guardianId: string) =>
    as(tx, staff("sales"), () => rows(tx, sql`update guardian set phone = ${phone()}, version = version + 1 where id = ${guardianId} returning 1`));

  it("a new phone number ends invitation and shared-phone links and open invitation codes; staff codes and their links stay", () =>
    scenario(async (tx) => {
      const f = await family(tx);
      await redeem(tx, await inviteCode(tx, f), "z-invitation");
      await as(tx, system(), () => linkSharedPhone(tx, { phone: f.phone, zaloUserId: "z-phone", proven: true }));
      await redeem(tx, (await staffCode(tx, f)).code, "z-staff");
      const other = await family(tx);
      const openInvitation = await inviteCode(tx, other);
      const openStaff = await staffCode(tx, other);
      // An update that leaves the number alone ends nothing.
      await as(tx, staff("sales"), () => tx.execute(sql`update guardian set full_name = 'Phụ huynh 2 (FAKE)', phone = phone where id = ${f.guardianId}`));
      expect(await linksOf(tx, f.guardianId)).toHaveLength(3);
      expect(await setPhone(tx, f.guardianId)).toHaveLength(1);
      expect(await setPhone(tx, other.guardianId)).toHaveLength(1);
      expect(await linksOf(tx, f.guardianId)).toEqual([{ u: "z-staff", source: "staff_code" }]);
      expect(await redeem(tx, openInvitation, "z5")).toEqual({ outcome: "expired" });
      expect((await redeem(tx, openStaff.code, "z6")).outcome).toBe("linked");
    }));

  it("a staff code confirms a link made by invitation, which then survives a new phone number", () =>
    scenario(async (tx) => {
      const f = await family(tx);
      await redeem(tx, await inviteCode(tx, f), "z1");
      expect(await redeem(tx, (await staffCode(tx, f)).code, "z1")).toEqual({ outcome: "linked", guardianId: f.guardianId, isNew: false });
      await setPhone(tx, f.guardianId);
      expect(await linksOf(tx, f.guardianId)).toEqual([{ u: "z1", source: "staff_code" }]);
    }));

  it("a merge moves links and codes to the kept parent, also when it takes the other number", () =>
    scenario(async (tx) => {
      const [keep, merge] = [await family(tx), await family(tx)];
      await redeem(tx, await inviteCode(tx, keep), "z-keep");
      const open = await inviteCode(tx, merge);
      await as(tx, system(), () => linkSharedPhone(tx, { phone: merge.phone, zaloUserId: "z-merge", proven: true }));
      expect(await linkCount(tx)).toBeGreaterThanOrEqual(2);
      await as(tx, staff("owner"), () => tx.execute(sql`select * from app_merge_parents(${keep.guardianId}, ${merge.guardianId}, 1, 1, '{"phone": "merged"}'::jsonb)`));
      expect(await linksOf(tx, keep.guardianId)).toEqual([
        { u: "z-keep", source: "invitation" },
        { u: "z-merge", source: "shared_phone" },
      ]);
      expect(await redeem(tx, open, "z-new")).toEqual({ outcome: "linked", guardianId: keep.guardianId, isNew: true });
    }));

  it("another Official Account, or none, ends every link and code of that center only", () =>
    scenario(async (tx) => {
      const f = await family(tx);
      const c = await staffCode(tx, f);
      const other = await linkCount(tx, B);
      await setRequestContext(tx, system());
      await tx.execute(sql`update message_channel_credential set status = 'auth_failed' where channel = 'zalo'`);
      expect(await linkCount(tx)).toBeGreaterThan(0);
      await tx.execute(sql`update message_channel_credential set account_id = 'fake-oa-new' where channel = 'zalo'`);
      expect(await linkCount(tx)).toBe(0);
      expect(await redeem(tx, c.code, "z1")).toEqual({ outcome: "unknown" });
      await redeem(tx, (await staffCode(tx, f)).code, "z1");
      expect(await linkCount(tx)).toBe(1);
      await tx.execute(sql`delete from message_channel_credential where channel = 'zalo'`);
      expect(await linkCount(tx)).toBe(0);
      expect(await linkCount(tx, B)).toBe(other);
      expect(other).toBeGreaterThan(0);
    }));

  it("unfollowing keeps the link; following again clears it; an older or repeated event changes nothing", () =>
    scenario(async (tx) => {
      const f = await family(tx);
      await redeem(tx, (await staffCode(tx, f)).code, "z1");
      const anHourAgo = Date.now() - 3_600_000;
      const at = (minutes: number) => new Date(anHourAgo + minutes * 60_000);
      const event = (kind: "follow" | "unfollow", when: Date | null, u = "z1") => as(tx, system(), () => recordFollowEvent(tx, { zaloUserId: u, kind, at: when }));
      expect(await event("unfollow", at(0)), "older than the link").toBe(false);
      // The same link, made two hours ago.
      await tx.execute(sql`delete from guardian_channel_link where external_user_id = 'z1'`);
      await tx.execute(sql`insert into guardian_channel_link (tenant_id, channel, external_user_id, guardian_id, source, created_at)
        values (${A.id}, 'zalo', 'z1', ${f.guardianId}, 'staff_code', now() - interval '2 hours')`);
      expect(await event("unfollow", at(10))).toBe(true);
      expect(await statusOf(tx, f)).toBe("unfollowed");
      expect(await event("unfollow", at(10)), "repeated").toBe(false);
      expect(await event("follow", at(5)), "late").toBe(false);
      expect(await statusOf(tx, f)).toBe("unfollowed");
      expect(await event("follow", at(20))).toBe(true);
      expect(await statusOf(tx, f)).toBe("linked");
      expect(await event("unfollow", null)).toBe(true);
      expect(await event("follow", null, "nobody")).toBe(false);
      expect(await code(tx, (sp) => sp.execute(sql`update guardian_channel_link set guardian_id = guardian_id`))).toBe("42501");
    }));

  it("staff remove every link of the parent; the old code does not bring it back", () =>
    scenario(async (tx) => {
      const f = await family(tx);
      const c = await staffCode(tx, f);
      await redeem(tx, c.code, "z1");
      await redeem(tx, (await staffCode(tx, f)).code, "z2");
      expect(await as(tx, staff("sales"), () => made(removeZaloLinks(tx, f)))).toEqual({ removed: 2 });
      expect(await as(tx, staff("sales"), () => made(removeZaloLinks(tx, f)))).toEqual({ removed: 0 });
      expect((await redeem(tx, c.code, "z1")) as { isNew: boolean }).toMatchObject({ isNew: false });
      expect(await linksOf(tx, f.guardianId)).toEqual([]);
      expect((await audits(tx, f.guardianId)).filter((a) => a.action === "guardian.channel_unlinked")).toEqual([
        { action: "guardian.channel_unlinked", actor: "user", data: { channel: "zalo", reason: "staff" } },
      ]);
    }));

  it("removing the links also ends the parent's unused codes, and nobody else's", () =>
    scenario(async (tx) => {
      const [f, g] = [await family(tx), await family(tx)];
      const openInvite = await inviteCode(tx, f); // only for a parent who is not linked yet
      await redeem(tx, (await staffCode(tx, f)).code, "z1");
      const [openStaff, other] = [await staffCode(tx, f), await staffCode(tx, g)];
      expect(await as(tx, staff("sales"), () => made(removeZaloLinks(tx, f)))).toEqual({ removed: 1 });
      expect(await redeem(tx, openStaff.code, "z2")).toEqual({ outcome: "expired" });
      expect(await redeem(tx, openInvite, "z3")).toEqual({ outcome: "expired" });
      expect(await linksOf(tx, f.guardianId)).toEqual([]);
      expect((await redeem(tx, other.code, "z4")).outcome).toBe("linked");
    }));
});

/** The number of Zalo links of the center, as its system actor. */
async function linkCount(tx: Tx, t: SeedTenant = A): Promise<number> {
  await setRequestContext(tx, system(t));
  const [r] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from guardian_channel_link`);
  return r.n;
}

describe("who may see and do what", () => {
  it("follows roles.md: writers make codes and remove links, the accountant sees the state, nobody else anything", () =>
    scenario(async (tx) => {
      const f = await family(tx);
      const contexts: [string, RequestContext][] = [...STAFF_ROLES.map((r): [string, RequestContext] => [r, staff(r)]), ["anonymous", anonymousContext(A.id)], ["system", system()]];
      for (const [who, ctx] of contexts) {
        await setRequestContext(tx, ctx);
        const reads = [...WRITERS, "accountant"].includes(who as StaffRole);
        const writes = WRITERS.includes(who as StaffRole);
        expect(await code(tx, (sp) => getGuardianZaloStatus(sp, f.studentId)), who).toBe(reads ? null : "42501");
        expect(await code(tx, (sp) => createStaffLinkCode(sp, f)), who).toBe(writes ? null : "42501");
        expect(await code(tx, (sp) => getLinkCodeState(sp, randomUUID())), who).toBe(writes ? null : "42501");
        expect(await code(tx, (sp) => removeZaloLinks(sp, f)), who).toBe(writes ? null : "42501");
        const sys = who === "system" ? null : "42501";
        expect(await code(tx, (sp) => redeemLinkCode(sp, { code: generateLinkCode(), zaloUserId: "z" })), who).toBe(sys);
        expect(await code(tx, (sp) => linkSharedPhone(sp, { phone: f.phone, zaloUserId: "z", proven: true })), who).toBe(sys);
        expect(await code(tx, (sp) => listZaloInvitesDue(sp)), who).toBe(sys);
        expect(await code(tx, (sp) => createInviteLinkCode(sp, { messageId: randomUUID(), phone: f.phone })), who).toBe(sys);
        // Codes are readable by nobody, and the internal link function is not callable.
        expect(await code(tx, (sp) => sp.execute(sql`select code_hash from guardian_link_code`)), who).toBe("42501");
        expect(await code(tx, (sp) => sp.execute(sql`delete from guardian_link_code`)), who).toBe("42501");
        expect(await code(tx, (sp) => sp.execute(sql`select app_zalo_link_make('z', ${f.guardianId}, 'staff_code')`)), who).toBe("42501");
      }
    }));

  it("a child of another branch or center is not found, and neither is a parent of another child", () =>
    scenario(async (tx) => {
      const [f, g] = [await family(tx, { branchId: B2 }), await family(tx, { branchId: B1 })];
      await redeem(tx, (await staffCode(tx, f)).code, "z1");
      const outside: RequestContext[] = [staff("branch_manager", [B1]), staff("sales", [B1]), staff("owner", undefined, B)];
      for (const ctx of outside) {
        await setRequestContext(tx, ctx);
        expect(await getGuardianZaloStatus(tx, f.studentId)).toEqual([]);
        expect(await createStaffLinkCode(tx, f)).toEqual(refused("not_found"));
        expect(await removeZaloLinks(tx, f)).toEqual(refused("not_found"));
      }
      await setRequestContext(tx, staff("branch_manager", [B1]));
      expect(await createStaffLinkCode(tx, { studentId: g.studentId, guardianId: f.guardianId })).toEqual(refused("not_found"));
      expect(await removeZaloLinks(tx, { studentId: g.studentId, guardianId: f.guardianId })).toEqual(refused("not_found"));
      expect(await linksOf(tx, f.guardianId)).toHaveLength(1);
    }));

  it("only the owner changes the link of a parent who also has a child outside the caller's branches (defaults row 83)", () =>
    scenario(async (tx) => {
      const f = await family(tx, { branchId: B1 });
      const sibling = await family(tx, { branchId: B2, guardianId: f.guardianId });
      const open = await as(tx, staff("owner"), () => made(createStaffLinkCode(tx, f)));
      await redeem(tx, await inviteCode(tx, f), "z1");
      for (const role of ["branch_manager", "sales"] as const) {
        for (const [branch, child] of [[B1, f], [B2, sibling]] as const) {
          await setRequestContext(tx, staff(role, [branch]));
          expect(await createStaffLinkCode(tx, child), role).toEqual(refused("zalo_links.guardian_shared_other_branch"));
          expect(await removeZaloLinks(tx, child), role).toEqual(refused("zalo_links.guardian_shared_other_branch"));
          expect((await getGuardianZaloStatus(tx, child.studentId))[0].state, role).toBe("linked");
        }
      }
      // Nothing changed, and nothing was logged as done.
      expect(await linksOf(tx, f.guardianId)).toEqual([{ u: "z1", source: "invitation" }]);
      expect((await redeem(tx, open.code, "z2")).outcome).toBe("linked");
      expect((await audits(tx, f.guardianId)).filter((a) => a.actor === "user")).toHaveLength(1);
      // Staff who hold both branches, and the owner whatever branches the context names.
      expect(await as(tx, staff("sales", [B1, B2]), () => made(removeZaloLinks(tx, f)))).toEqual({ removed: 2 });
      expect((await as(tx, staff("owner", [B1]), () => createStaffLinkCode(tx, f))).ok).toBe(true);
      expect(await code(tx, (sp) => sp.execute(sql`select app_zalo_parent_shared(${f.guardianId})`))).toBe("42501");
      // Without the other child the rule no longer applies.
      await as(tx, staff("owner"), () => tx.execute(sql`delete from student_guardian where student_id = ${sibling.studentId}`));
      expect((await as(tx, staff("sales", [B1]), () => createStaffLinkCode(tx, f))).ok).toBe(true);
    }));

  it("a code works in its own center only, and its state is for the person who made it", () =>
    scenario(async (tx) => {
      const f = await family(tx);
      const c = await staffCode(tx, f);
      expect(await as(tx, system(B), () => redeemLinkCode(tx, { code: c.code, zaloUserId: "z1" }))).toEqual({ outcome: "unknown" });
      expect(await as(tx, staff("owner"), () => getLinkCodeState(tx, c.codeId))).toBeNull();
      expect(await as(tx, staff("owner", undefined, B), () => getLinkCodeState(tx, c.codeId))).toBeNull();
      expect(await as(tx, staff("sales"), () => getLinkCodeState(tx, c.codeId))).toBe("waiting");
    }));

  it("the public page gets the center's own Official Account id, or nothing", async () => {
    expect(await getZaloAccountId(A.id, app.db)).toBe(`fake-oa-${A.subdomain}`);
    expect(await getZaloAccountId(B.id, app.db)).toBe(`fake-oa-${B.subdomain}`);
    await scenario(async (tx) => {
      await as(tx, system(), () => tx.execute(sql`delete from message_channel_credential`));
      expect(await getZaloAccountId(A.id, tx as unknown as Db)).toBeNull();
    });
  });
});

describe("the invitation", () => {
  const due = (tx: Tx, ...families: Family[]) =>
    as(tx, system(), async () => (await listZaloInvitesDue(tx)).filter((d) => families.some((f) => f.guardianId === d.guardianId)));

  it("is due once per parent after a recent consent, and never again once filed, linked or switched off", () =>
    scenario(async (tx) => {
      const f = await family(tx);
      expect(await due(tx, f), "no consent").toEqual([]);
      await consent(tx, f.studentId, "granted", 1);
      expect(await due(tx, f)).toEqual([{ branchId: B1, studentId: f.studentId, guardianId: f.guardianId }]);
      const sibling = await family(tx, { guardianId: f.guardianId });
      await consent(tx, sibling.studentId, "granted");
      expect(await due(tx, f), "one row, about the newest consent").toEqual([{ branchId: B1, studentId: sibling.studentId, guardianId: f.guardianId }]);
      await tx.transaction(async (sp) => {
        await setRequestContext(sp as Tx, staff("owner"));
        await sp.execute(sql`insert into message_setting (tenant_id, message_type, enabled, updated_by) values (${A.id}, 'zalo_follow_invite', false, ${staff("owner").userId})`);
        expect(await due(sp as Tx, f), "switched off").toEqual([]);
        await setRequestContext(sp as Tx, staff("owner"));
        await sp.execute(sql`delete from message_setting where message_type = 'zalo_follow_invite'`);
      });
      const id = await invite(tx, f);
      expect(await due(tx, f), "filed").toEqual([]);
      expect(await isZaloInviteObsolete(tx, id)).toBe(false);
      const g = await family(tx);
      await consent(tx, g.studentId, "granted");
      expect(await due(tx, g)).toHaveLength(1);
      await redeem(tx, (await staffCode(tx, g)).code, "z1");
      expect(await due(tx, g), "linked").toEqual([]);
    }));

  it("is not due for an old or withdrawn consent, or when the child alone receives messages", () =>
    scenario(async (tx) => {
      const [old, withdrawn, alone, both] = [await family(tx), await family(tx), await family(tx, { recipient: "student" }), await family(tx, { recipient: "both" })];
      await consent(tx, old.studentId, "granted", 49);
      await consent(tx, withdrawn.studentId, "granted", 2);
      await consent(tx, withdrawn.studentId, "withdrawn", 1);
      await consent(tx, alone.studentId, "granted");
      await consent(tx, both.studentId, "granted");
      expect((await due(tx, old, withdrawn, alone, both)).map((d) => d.guardianId)).toEqual([both.guardianId]);
    }));

  it("gets one live code of 7 days while it waits, none once the parent is linked", () =>
    scenario(async (tx) => {
      const f = await family(tx);
      const id = await invite(tx, f);
      const first = (await createInviteLinkCode(tx, { messageId: id, phone: f.phone }))!;
      const second = (await createInviteLinkCode(tx, { messageId: id, phone: f.phone }))!;
      expect(second.expiresAt.getTime() - Date.now()).toBeGreaterThan(6.9 * 86_400_000);
      expect(await redeem(tx, first.code, "z1")).toEqual({ outcome: "expired" });
      expect((await redeem(tx, second.code, "z1")).outcome).toBe("linked");
      expect(await createInviteLinkCode(tx, { messageId: id, phone: f.phone })).toBeNull();
      expect(await isZaloInviteObsolete(tx, id)).toBe(true);
      expect((await audits(tx, f.guardianId)).map((a) => a.data)).toEqual([{ channel: "zalo", via: "invitation" }]);
    }));

  it("gets no code for a number that is no longer the parent's", () =>
    scenario(async (tx) => {
      const f = await family(tx);
      const id = await invite(tx, f);
      expect(await code(tx, (sp) => createInviteLinkCode(sp, { messageId: id, phone: phone() }))).toBe("40001");
      expect(await createInviteLinkCode(tx, { messageId: id, phone: f.phone })).not.toBeNull();
    }));

  it("goes to a guardian only, is filed by the system only, and never stores a code", () =>
    scenario(async (tx) => {
      const f = await family(tx);
      const insert = (kind: string, guardianId: string | null, by: string | null = null) => (sp: Tx) =>
        sp.execute(sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, guardian_id, related_type, related_id, requested_by)
          values (${A.id}, ${B1}, 'zalo_follow_invite', ${kind}, ${f.studentId}, ${guardianId}, 'student', ${f.studentId}, ${by})`);
      for (const role of STAFF_ROLES) {
        await setRequestContext(tx, staff(role));
        expect(await code(tx, insert("guardian", f.guardianId, staff(role).userId)), role).toBe("42501");
      }
      await setRequestContext(tx, system());
      expect(await code(tx, insert("student", null))).toBe("23514");
      const id = await invite(tx, f);
      const store = (text: string) => code(tx, (sp) => sp.execute(sql`update message set rendered_text = ${text} where id = ${id}`));
      expect(await store(`https://mau-a.example.com/zalo#${generateLinkCode()}`)).toBe("23514");
      expect(await store("https://mau-a.example.com/zalo#***")).toBeNull();
      expect(await rows(tx, sql`select related_ok, cancelled from app_message_render_values(${id})`)).toEqual([{ related_ok: true, cancelled: false }]);
    }));
});

describe("clean-up of old codes (0189)", () => {
  // As the owner role: the app role reads no code. The function is tested as the app role below. The seed has a
  // code of its own, which may be old: both cases clean up once first.
  const plant = (tx: Tx, t: SeedTenant, guardianId: string, ageDays: number, usedBy: string | null) =>
    as(tx, system(t), async () => {
      const id = randomUUID();
      await tx.execute(sql`insert into guardian_link_code (id, tenant_id, channel, guardian_id, source, code_hash, expires_at, created_at, used_at, used_by, outcome)
        values (${id}, ${t.id}, 'zalo', ${guardianId}, 'invitation', ${hashLinkCode(generateLinkCode())}, now() + make_interval(days => ${7 - ageDays}),
                now() - make_interval(days => ${ageDays}, mins => 1), ${usedBy ? sql`now()` : null}, ${usedBy}, ${usedBy ? "linked" : null})`);
      return id;
    });
  const left = (tx: Tx, t: SeedTenant) =>
    as(tx, system(t), async () => (await rows<{ id: string }>(tx, sql`select id from guardian_link_code`)).map((r) => r.id));

  it("deletes the center's codes of over 30 days for every parent, used or not, and nothing else", () =>
    scenario(async (tx) => {
      await as(tx, system(), () => deleteOldLinkCodes(tx));
      const [f, g] = [await family(tx), await family(tx)];
      const old = [await plant(tx, A, f.guardianId, 30, "z1"), await plant(tx, A, g.guardianId, 45, null)];
      const kept = [await plant(tx, A, f.guardianId, 29, "z1"), await plant(tx, A, g.guardianId, 0, null)];
      const [other] = await as(tx, system(B), () => rows<{ id: string }>(tx, sql`select id from guardian where merged_into_id is null limit 1`));
      const foreign = await plant(tx, B, other.id, 45, "z2");
      const live = await inviteCode(tx, f);
      expect((await redeem(tx, live, "z1")).outcome).toBe("linked");
      expect(await as(tx, system(), () => deleteOldLinkCodes(tx))).toBe(2);
      const ids = await left(tx, A);
      for (const id of old) expect(ids).not.toContain(id);
      for (const id of kept) expect(ids).toContain(id);
      expect(await left(tx, B), "another center").toContain(foreign);
      expect(await linksOf(tx, f.guardianId), "the link stays").toEqual([{ u: "z1", source: "invitation" }]);
      expect(await as(tx, system(), () => deleteOldLinkCodes(tx)), "again").toBe(0);
    }, owner.db));

  it("runs as the app role for the system actor of a center only", () =>
    scenario(async (tx) => {
      await as(tx, system(), () => deleteOldLinkCodes(tx));
      expect(await as(tx, system(), () => deleteOldLinkCodes(tx))).toBe(0);
      for (const ctx of [...STAFF_ROLES.map((r) => staff(r)), anonymousContext(A.id)]) {
        await setRequestContext(tx, ctx);
        expect(await code(tx, deleteOldLinkCodes), ctx.role ?? "anonymous").toBe("42501");
      }
    }));

  it("rolls back and re-applies, and refuses while an account change is on record", () =>
    scenario(async (tx) => {
      const state = async () =>
        (
          await rows(
            tx,
            sql`select to_regprocedure('app_guardian_link_code_cleanup()') is not null as fn,
                       (select pg_get_constraintdef(oid) like '%message_channel.account_changed%' from pg_constraint where conname = 'audit_log_action_check') as action`,
          )
        )[0];
      expect(await state()).toEqual({ fn: true, action: true });
      await tx.execute(sql.raw(ROLLBACK_0189));
      expect(await state()).toEqual({ fn: false, action: false });
      await tx.execute(sql.raw(REAPPLY_0189));
      expect(await state()).toEqual({ fn: true, action: true });
      await as(tx, system(), () =>
        writeAudit(tx, {
          action: "message_channel.account_changed",
          entityType: "tenant",
          entityId: A.id,
          metadata: { channel: "zalo", previousAccountId: "fake-oa-1", accountId: "fake-oa-2", endedCount: 0 },
          actor: { type: "system" },
        }),
      );
      expect(await audits(tx, A.id)).toContainEqual({
        action: "message_channel.account_changed",
        actor: "system",
        data: { channel: "zalo", previousAccountId: "fake-oa-1", accountId: "fake-oa-2", endedCount: 0 },
      });
      await expect(tx.transaction((sp) => sp.execute(sql.raw(ROLLBACK_0189)))).rejects.toMatchObject({
        cause: { message: expect.stringMatching(/message_channel.account_changed entries.*before rolling back 0189/) },
      });
    }, owner.db));
});

describe("rollback of 0187", () => {
  const state = async (tx: Tx) =>
    (
      await rows<Record<string, unknown>>(
        tx,
        sql`select to_regclass('public.guardian_link_code')::text as "table",
                   (select count(*)::int from pg_attribute where attrelid = 'guardian_channel_link'::regclass and attname in ('source', 'unfollowed_at', 'follow_event_at') and not attisdropped) as columns,
                   (select count(*)::int from pg_proc where pronamespace = 'public'::regnamespace and prosrc like '%zalo_follow_invite%') as functions,
                   (select count(*)::int from pg_constraint where pg_get_constraintdef(oid) like '%zalo_follow_invite%') as checks,
                   (select prosrc like '%guardian_link_code%' from pg_proc where proname = 'guardian_channel_link_follow_merge') as merge`,
      )
    )[0];

  it("rolls back and re-applies, and keeps the links", () =>
    scenario(async (tx) => {
      await setRequestContext(tx, system());
      const links = sql`select external_user_id, guardian_id from guardian_channel_link`;
      const kept = await rows(tx, links);
      expect(kept).toHaveLength(1);
      const before = await state(tx);
      expect(before).toEqual({ table: "guardian_link_code", columns: 3, functions: 5, checks: 6, merge: true });
      await tx.execute(sql.raw(ROLLBACK_0187));
      expect(await state(tx)).toEqual({ table: null, columns: 0, functions: 0, checks: 0, merge: false });
      expect(await rows(tx, links)).toEqual(kept);
      await tx.execute(sql.raw(REAPPLY_0187));
      expect(await state(tx)).toEqual(before);
      expect(await rows(tx, sql`select source from guardian_channel_link`)).toEqual([{ source: "simulator" }]);
    }, owner.db));

  it("refuses while an invitation exists", () =>
    scenario(async (tx) => {
      await invite(tx, await family(tx));
      await expect(tx.transaction((sp) => sp.execute(sql.raw(ROLLBACK_0187)))).rejects.toMatchObject({
        cause: { message: expect.stringMatching(/zalo_follow_invite messages.*before rolling back 0187/) },
      });
    }, owner.db));

  it("refuses while an audit entry carries a new action", () =>
    scenario(async (tx) => {
      await setRequestContext(tx, system());
      await tx.execute(sql`insert into audit_log (tenant_id, actor_type, action, entity_type) values (${A.id}, 'system', 'guardian.link_code_created', 'guardian')`);
      await expect(tx.transaction((sp) => sp.execute(sql.raw(ROLLBACK_0187)))).rejects.toMatchObject({
        cause: { message: expect.stringMatching(/audit_log has Zalo linking entries/) },
      });
    }, owner.db));
});
