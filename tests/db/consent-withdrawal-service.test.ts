// Issue #175: the portal consent-withdrawal service (getConsentSettings, changeConsent) as the APP
// role in the anonymous context, the audit entries it writes, and the staff recordConsent rule for
// notes. Fixtures live in rolled-back transactions, so the seed stays intact.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { anonymousContext, type RequestContext, type UserContext } from "@/db/context";
import { setRequestContext, withTenant } from "@/db/tenant";
import { changeConsent, getConsentSettings } from "@/features/consent-withdrawal/service";
import { recordConsent } from "@/features/students/service";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

vi.mock("@/lib/env", () => ({ env: () => ({ FEATURE_CONSENT_WITHDRAWAL: "on" }) }));

const [A, B] = SEED_TENANTS;
const owner = (t = A): UserContext => ({ tenantId: t.id, userId: t.users.find((u) => u.role === "owner")!.id, role: "owner", branchIds: t.branches.map((b) => b.id) });
const anon = () => anonymousContext(A.id);
const portal = A.records.portalAccount;
const child = portal.studentIds[0];
const session = { tenantId: A.id, portalAccountId: portal.id, kind: "guardian" as const };
const otherTenantChild = B.records.portalAccount.studentIds[0];

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function inRolledBack<T>(c: RequestContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  let out: T | undefined;
  await withTenant(
    c,
    async (tx) => {
      out = await fn(tx);
      throw new Rollback();
    },
    app.db,
  ).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
  return out as T;
}
type AuditRow = { action: string; entity_id: string; actor_type: string; data: Record<string, unknown> };
/** The audit entries of this transaction, read as the owner. */
async function audits(tx: Tx): Promise<AuditRow[]> {
  await setRequestContext(tx, owner());
  const r = (await tx.execute(
    sql`select action, entity_id, actor_type, data from audit_log where occurred_at >= now() and action like 'consent.%' order by id`,
  )) as unknown as AuditRow[];
  await setRequestContext(tx, anon());
  return r;
}
const ids = { studentId: child };

describe("getConsentSettings", () => {
  it("lists the account's children with ISO dates and no other family", async () => {
    const list = await inRolledBack(anon(), async (tx) => {
      await changeConsent(tx, session, { ...ids, scope: "messages", decision: "withdrawn" });
      return getConsentSettings(tx, session);
    });
    expect(list.map((c) => c.studentId).sort()).toEqual([...portal.studentIds].sort());
    const mine = list.find((c) => c.studentId === child)!;
    expect(mine.scopes.messages.decision).toBe("withdrawn");
    expect(mine.scopes.messages.decidedAt).toMatch(/Z$/);
    expect(Object.keys(mine.scopes).sort()).toEqual(["data_use", "messages", "portal"]);
  });

  it("is empty for an account of another center", async () => {
    const list = await inRolledBack(anon(), (tx) => getConsentSettings(tx, { tenantId: A.id, portalAccountId: B.records.portalAccount.id }));
    expect(list).toEqual([]);
  });
});

describe("changeConsent", () => {
  it("withdraws messages and audits it once, without a note", async () => {
    const r = await inRolledBack(anon(), async (tx) => {
      const res = await changeConsent(tx, session, { ...ids, scope: "messages", decision: "withdrawn" });
      return { res, log: await audits(tx) };
    });
    expect(r.res).toMatchObject({ ok: true, data: { changed: true } });
    expect(r.log).toHaveLength(1);
    expect(r.log[0]).toMatchObject({
      action: "consent.withdrawn",
      entity_id: child,
      actor_type: "anonymous",
      data: { scope: "messages", source: "portal", guardianId: portal.guardianId, selfDecided: false, explained: false },
    });
    expect(r.log[0].data).not.toHaveProperty("accessRemains");
  });

  it("a double submit changes nothing and writes no audit entry", async () => {
    const r = await inRolledBack(anon(), async (tx) => {
      const first = await changeConsent(tx, session, { ...ids, scope: "messages", decision: "withdrawn" });
      const again = await changeConsent(tx, session, { ...ids, scope: "messages", decision: "withdrawn" });
      return { first, again, log: await audits(tx) };
    });
    expect(r.first).toMatchObject({ ok: true, data: { changed: true } });
    expect(r.again).toMatchObject({ ok: true, data: { changed: false } });
    expect(r.log).toHaveLength(1);
  });

  it("granting again is audited as consent.recorded", async () => {
    const r = await inRolledBack(anon(), async (tx) => {
      await changeConsent(tx, session, { ...ids, scope: "messages", decision: "withdrawn" });
      const res = await changeConsent(tx, session, { ...ids, scope: "messages", decision: "granted" });
      return { res, log: await audits(tx) };
    });
    expect(r.res).toMatchObject({ ok: true, data: { changed: true } });
    expect(r.log.map((e) => e.action)).toEqual(["consent.withdrawn", "consent.recorded"]);
    expect(r.log[1].data).toEqual({ scope: "messages", decision: "granted", source: "portal", guardianId: portal.guardianId });
  });

  it("withdrawing the portal needs the confirmation, then reports remaining and accessRemains", async () => {
    const r = await inRolledBack(anon(), async (tx) => {
      const refused = await changeConsent(tx, session, { ...ids, scope: "portal", decision: "withdrawn" });
      const done = await changeConsent(tx, session, { ...ids, scope: "portal", decision: "withdrawn", confirm: true });
      return { refused, done, log: await audits(tx) };
    });
    expect(r.refused).toMatchObject({ ok: false, error: { code: "consent.confirmation_required" } });
    expect(r.done).toMatchObject({ ok: true, data: { changed: true, remaining: portal.studentIds.length - 1 } });
    expect(r.log).toHaveLength(1);
    expect(r.log[0].data).toMatchObject({ scope: "portal", accessRemains: portal.studentIds.length > 1 });
  });

  it("withdrawing the portal for the last visible child leaves nothing (the action signs out)", async () => {
    const r = await inRolledBack(anon(), async (tx) => {
      let last: Awaited<ReturnType<typeof changeConsent>> | undefined;
      for (const id of portal.studentIds) last = await changeConsent(tx, session, { studentId: id, scope: "portal", decision: "withdrawn", confirm: true });
      return { last, log: await audits(tx) };
    });
    expect(r.last).toMatchObject({ ok: true, data: { remaining: 0 } });
    expect(r.log.at(-1)!.data).toMatchObject({ scope: "portal", accessRemains: false });
  });

  it("maps refusals: another family or tenant is not_found, data_use and bad input are invalid", async () => {
    const r = await inRolledBack(anon(), async (tx) => ({
      other: await changeConsent(tx, session, { studentId: otherTenantChild, scope: "messages", decision: "withdrawn" }),
      stranger: await changeConsent(tx, session, { studentId: crypto.randomUUID(), scope: "messages", decision: "withdrawn" }),
      dataUse: await changeConsent(tx, session, { ...ids, scope: "data_use", decision: "withdrawn" }),
      extra: await changeConsent(tx, session, { ...ids, scope: "messages", decision: "withdrawn", tenantId: B.id }),
      log: await audits(tx),
    }));
    expect(r.other).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(r.stranger).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(r.dataUse).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
    expect(r.extra).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
    expect(r.log).toHaveLength(0);
  });
});

describe("staff recordConsent and notes (#175)", () => {
  const NOW = () => new Date("2026-12-07T03:00:00Z");
  const student = A.records.students.find((s) => A.records.studentGuardians.some((l) => l.studentId === s.id))!;
  const g = A.records.studentGuardians.find((l) => l.studentId === student.id)!.guardianId;
  const input = (over: Record<string, unknown> = {}) => ({ studentId: student.id, guardianId: g, scopes: ["messages"], decision: "withdrawn", date: "2026-12-01", ...over });

  it("refuses a withdrawal without a note as a field error and writes nothing", async () => {
    const r = await inRolledBack(owner(), async (tx) => {
      const res = await recordConsent({ tx, now: NOW }, owner(), input());
      return { res, log: await audits(tx) };
    });
    expect(r.res).toMatchObject({ ok: false, error: { fields: { note: "students.consent_note_required" } } });
    expect(r.log).toHaveLength(0);
  });

  it("records a withdrawal with a note as consent.withdrawn without the note in the log", async () => {
    const r = await inRolledBack(owner(), async (tx) => {
      const res = await recordConsent({ tx, now: NOW }, owner(), input({ note: "Phụ huynh gọi điện (FAKE)" }));
      return { res, log: await audits(tx) };
    });
    expect(r.res.ok).toBe(true);
    expect(r.log).toHaveLength(1);
    expect(r.log[0].action).toBe("consent.withdrawn");
    expect(r.log[0].data).toEqual({ scope: "messages", source: "staff", guardianId: g, selfDecided: false, explained: true });
    expect(JSON.stringify(r.log[0].data)).not.toContain("FAKE");
  });

  it("a grant that reverses a portal withdrawal needs a note (database rule mapped to the field)", async () => {
    const r = await inRolledBack(anon(), async (tx) => {
      const sess = { tenantId: A.id, portalAccountId: portal.id, kind: "guardian" as const };
      await changeConsent(tx, sess, { ...ids, scope: "messages", decision: "withdrawn" });
      await setRequestContext(tx, owner());
      const bare = await recordConsent({ tx, now: () => new Date() }, owner(), { studentId: child, guardianId: portal.guardianId, scopes: ["messages"], decision: "granted", date: new Date().toISOString().slice(0, 10) });
      const noted = await recordConsent({ tx, now: () => new Date() }, owner(), { studentId: child, guardianId: portal.guardianId, scopes: ["messages"], decision: "granted", date: new Date().toISOString().slice(0, 10), note: "Đã xác nhận lại (FAKE)" });
      return { bare, noted };
    });
    expect(r.bare).toMatchObject({ ok: false, error: { fields: { note: "students.consent_note_required" } } });
    expect(r.noted.ok).toBe(true);
  });
});
