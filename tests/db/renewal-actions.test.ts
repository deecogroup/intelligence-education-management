// Renewal Server Actions and page guards (issue #127 AC5) against the real database, as the APP role.
// The service tests call the service directly; here the ACTIONS run (requireStaff -> withTenant ->
// service -> handleStaffAction), so the wiring is covered: HR and teachers get `auth.forbidden` on
// every renewal write action and an audited `permission.denied` entry (written in its own
// transaction, found by a unique user agent); the accountant is refused on writes too; and the
// page guard (checkPageAccess) refuses HR and teachers on the list and the rule page with an entry.
// The action's transaction is the test's rolled-back one (withTenant is routed to it); the session,
// headers and Next's connection() are stubbed.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const state = vi.hoisted(() => ({ tx: null as unknown, session: null as unknown, userAgent: "", route: 0 }));

vi.mock("@/db", async (orig) => ({
  ...(await orig<typeof import("@/db")>()),
  // The action's own transaction is the test's rolled-back one (first call only); the audit of a
  // denial opens its own, real transaction (that is the point: it survives the rollback).
  withTenant: async (...args: Parameters<typeof import("@/db")["withTenant"]>) => {
    if (state.route > 0) {
      state.route--;
      return args[1](state.tx as Tx);
    }
    return (await orig<typeof import("@/db")>()).withTenant(...args);
  },
}));
vi.mock("@/lib/auth", async (orig) => ({ ...(await orig<typeof import("@/lib/auth")>()), requireStaff: async () => state.session }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": state.userAgent }) }));
vi.mock("next/server", async (orig) => ({ ...(await orig<typeof import("next/server")>()), connection: async () => {} }));

import { linkRenewalAction, markRenewalLostAction, recordRenewalContactAction, reopenRenewalAction, updateRenewalAction } from "@/app/staff/renewals/actions";
import { deleteRenewalRuleAction, saveRenewalRuleAction } from "@/app/staff/courses/actions";
import { checkPageAccess } from "@/lib/permissions";

const [A] = SEED_TENANTS;
const [B1] = A.branches.map((b) => b.id);
const user = (role: StaffRole) => A.users.find((u) => u.role === role)!;
const course = A.records.courses.find((c) => c.billingUnit === "sessions" && c.branchIds.includes(B1))!;
const NIL = "00000000-0000-4000-8000-000000000000";

function sessionOf(role: StaffRole) {
  const u = user(role);
  const ctx = { actorType: "user" as const, tenantId: A.id, userId: u.id, role, branchIds: role === "owner" ? A.branches.map((b) => b.id) : u.branchIds };
  return { ...ctx, ctx, fullName: u.fullName, expiresAt: new Date(Date.now() + 3600_000) };
}

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
/** Runs `fn` in a rolled-back transaction as `role` (the action sees it as its own). */
async function asRole<T>(role: StaffRole, fn: () => Promise<T>): Promise<T> {
  const session = sessionOf(role);
  let out: T | undefined;
  await withTenant(
    { ...sessionOf("owner").ctx },
    async (tx) => {
      await setRequestContext(tx, session.ctx);
      state.tx = tx;
      state.session = session;
      state.route = 1;
      out = await fn();
      throw new Rollback();
    },
    app.db,
  ).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
  return out as T;
}

async function deniedEntries(userAgent: string) {
  return withTenant(
    sessionOf("owner").ctx,
    async (tx) => (await tx.execute(sql`select data, entity_type, actor_user_id from audit_log where action = 'permission.denied' and user_agent = ${userAgent}`)) as unknown as { data: Record<string, unknown>; entity_type: string; actor_user_id: string }[],
    app.db,
  );
}
const freshAgent = () => (state.userAgent = `renewal-actions-${randomUUID()}`);

const ID = { renewalId: NIL, version: 1 };
const WRITES: [string, (role?: StaffRole) => Promise<unknown>, string][] = [
  ["recordRenewalContactAction", () => recordRenewalContactAction({ ...ID }), "renewals.write"],
  ["markRenewalLostAction", () => markRenewalLostAction({ ...ID, reason: "price" }), "renewals.write"],
  ["linkRenewalAction", () => linkRenewalAction({ ...ID, enrolmentId: NIL }), "renewals.write"],
  ["reopenRenewalAction", () => reopenRenewalAction({ ...ID }), "renewal_management.write"],
  ["updateRenewalAction", () => updateRenewalAction({ ...ID, nextCourseId: null }), "renewals.write"],
  ["saveRenewalRuleAction", () => saveRenewalRuleAction({ courseId: course.id, branchIds: [B1], sessionsLeftThreshold: 2 }), "renewal_rules.write"],
  ["deleteRenewalRuleAction", () => deleteRenewalRuleAction({ courseId: course.id, branchId: B1, version: 1 }), "renewal_rules.write"],
];

describe("renewal write actions: HR, teachers and the accountant get 403 with an audit entry (#127 AC5)", () => {
  for (const role of ["hr", "teacher", "accountant"] as const) {
    it.each(WRITES)(`${role}: %s`, async (_name, run, permission) => {
      const agent = freshAgent();
      const result = await asRole(role, run);
      expect(result).toEqual({ ok: false, error: { code: "auth.forbidden" } });
      const entries = await deniedEntries(agent);
      expect(entries).toHaveLength(1);
      expect(entries[0].actor_user_id).toBe(user(role).id);
      expect(entries[0].data).toMatchObject({ permission, role });
    });
  }

  it("sanity: the owner is not refused (a made-up renewal is not found, not forbidden)", async () => {
    const agent = freshAgent();
    const result = await asRole("owner", () => markRenewalLostAction({ ...ID, reason: "price" }));
    expect(result).toEqual({ ok: false, error: { code: "not_found" } });
    expect(await deniedEntries(agent)).toHaveLength(0);
  });

  it("sales never write rules, even at their own branch", async () => {
    const agent = freshAgent();
    expect(await asRole("sales", () => saveRenewalRuleAction({ courseId: course.id, branchIds: [A.branches[1].id], sessionsLeftThreshold: 2 }))).toEqual({ ok: false, error: { code: "auth.forbidden" } });
    const entries = await deniedEntries(agent);
    expect(entries).toHaveLength(1);
    expect(entries[0].data).toMatchObject({ permission: "renewal_rules.write", role: "sales" });
  });
});

describe("renewal pages: HR and teachers are refused and audited (#127 AC5)", () => {
  const PAGES = [
    ["list", "renewals"],
    ["rule page", "renewal_rules"],
  ] as const;
  for (const role of ["hr", "teacher"] as const) {
    it.each(PAGES)(`${role}: %s`, async (_label, resource) => {
      const agent = freshAgent();
      expect(await checkPageAccess(sessionOf(role), "read", resource)).toBe(false);
      const entries = await deniedEntries(agent);
      expect(entries).toHaveLength(1);
      expect(entries[0].data).toMatchObject({ permission: `${resource}.read`, role });
    });
  }
  it.each(["owner", "branch_manager", "sales", "accountant"] as const)("%s may read both pages", async (role) => {
    const agent = freshAgent();
    expect(await checkPageAccess(sessionOf(role), "read", "renewals")).toBe(true);
    expect(await checkPageAccess(sessionOf(role), "read", "renewal_rules")).toBe(true);
    expect(await deniedEntries(agent)).toHaveLength(0);
  });
});
