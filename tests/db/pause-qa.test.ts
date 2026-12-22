// QA additions for pausing an enrolment (issue #123): what the portal and the staff absence form
// show during a pause, tenant isolation of the pause service, and the denial of every pause action
// for every role, as the APP role. Every test runs in a rolled-back transaction.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { anonymousContext, type RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { cancelPause, changePauseEnd, endPauseToday, listEnrolmentPauses, listPauseReturns, pauseEnrolment } from "@/features/pauses/service";
import { addDays } from "@/features/classes/plan";
import { portalStudentSessions } from "@/features/portal-timetable/service";
import { todayIn } from "@/lib/format/date";
import type { PermissionContext } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { keepClassSessionsAhead } from "./session-time";

const [A, B] = SEED_TENANTS;
const sc = A.records.schedule;
const C1 = sc.classes.find((c) => c.code === "TN1-A")!;
const P1 = sc.classEnrolments.find((ce) => ce.classId === C1.id && ce.leftOn === null)!;
const TZ = "Asia/Ho_Chi_Minh";
const MISSING = "00000000-0000-4000-8000-0000000000ff";
type Ctx = PermissionContext & { branchIds: string[] };
const ctxOf = (role: StaffRole, t = A): Ctx => {
  const u = t.users.find((x) => x.role === role)!;
  return { tenantId: t.id, userId: u.id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds };
};
const asReq = (c: Ctx): RequestContext => ({ actorType: "user", tenantId: c.tenantId, userId: c.userId, role: c.role, branchIds: c.branchIds }) as RequestContext;
const body = { enrolmentId: P1.enrolmentId, startsOn: "2027-01-04", endsOn: "2027-01-10", reason: "Gia đình đi xa (mẫu)" };

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});
class Rollback extends Error {}
async function inRollback<T>(c: RequestContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  let out: T | undefined;
  await withTenant(c, async (tx) => {
    out = await fn(tx);
    throw new Rollback();
  }, app.db).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
  return out as T;
}
async function rows<T>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
async function status(fn: () => Promise<unknown>): Promise<string> {
  try {
    const r = (await fn()) as { ok?: boolean; error?: { code: string } } | undefined;
    if (r && r.ok === false) return r.error!.code;
    return "ok";
  } catch (e) {
    return (e as Error).constructor.name;
  }
}

describe("every pause action refuses sales, HR, teachers and (for writes) the accountant", () => {
  const DENIED_WRITE: StaffRole[] = ["sales", "hr", "teacher", "accountant"];
  it("pause, change end, cancel and end today answer forbidden before any lookup, even for an unknown id", async () => {
    for (const role of DENIED_WRITE) {
      const c = ctxOf(role);
      const out = await inRollback(asReq(c), async (tx) => ({
        pause: await status(() => pauseEnrolment({ tx }, c, body)),
        pauseUnknown: await status(() => pauseEnrolment({ tx }, c, { ...body, enrolmentId: MISSING })),
        change: await status(() => changePauseEnd({ tx }, c, { pauseId: MISSING, endsOn: "2027-01-12" })),
        cancel: await status(() => cancelPause({ tx }, c, { pauseId: MISSING })),
        endToday: await status(() => endPauseToday({ tx }, c, { pauseId: MISSING })),
        paused: (await rows<{ n: number }>(tx, sql`select count(*)::int as n from pause where enrolment_id = ${P1.enrolmentId}`))[0].n,
      }));
      for (const k of ["pause", "pauseUnknown", "change", "cancel", "endToday"] as const) expect(out[k], `${role} ${k}`).not.toBe("ok");
      expect(new Set([out.pause, out.pauseUnknown, out.change, out.cancel, out.endToday]).size, `${role}: same answer, no lookup`).toBe(1);
      expect(out.paused, role).toBe(0);
    }
  });
  it("reads: sales, HR and teachers cannot list pauses or returns; the accountant can", async () => {
    for (const role of ["sales", "hr", "teacher"] as StaffRole[]) {
      const c = ctxOf(role);
      const out = await inRollback(asReq(c), async (tx) => ({
        list: await status(() => listEnrolmentPauses({ tx }, c, P1.enrolmentId)),
        returns: await status(() => listPauseReturns({ tx }, c, {})),
      }));
      expect(out.list, role).not.toBe("ok");
      expect(out.returns, role).not.toBe("ok");
    }
    const acc = ctxOf("accountant");
    const ok = await inRollback(asReq(acc), async (tx) => status(() => listPauseReturns({ tx }, acc, {})));
    expect(ok).toBe("ok");
  });
});

describe("tenant isolation of pauses", () => {
  it("center B's owner cannot pause, list, change or cancel center A's enrolment or pause", async () => {
    const bo = ctxOf("owner", B);
    const out = await inRollback(asReq(ctxOf("owner")), async (tx) => {
      const ao = ctxOf("owner");
      const made = await pauseEnrolment({ tx }, ao, body);
      if (!made.ok) throw new Error(JSON.stringify(made));
      const pauseId = made.data.pauseId;
      await setRequestContext(tx, asReq(bo));
      return {
        pauseId,
        pause: await pauseEnrolment({ tx }, bo, { ...body, startsOn: "2027-01-12", endsOn: "2027-01-14" }),
        change: await changePauseEnd({ tx }, bo, { pauseId, endsOn: "2027-01-20", version: 0 }),
        cancel: await cancelPause({ tx }, bo, { pauseId, version: 0 }),
        endToday: await endPauseToday({ tx }, bo, { pauseId, version: 0 }),
        list: await listEnrolmentPauses({ tx }, bo, P1.enrolmentId),
        direct: await rows(tx, sql`select id from pause where tenant_id = ${A.id}`),
        returns: await listPauseReturns({ tx }, bo, { from: "2027-01-01", to: "2027-03-01" }),
      };
    });
    for (const k of ["pause", "change", "cancel", "endToday"] as const) {
      expect(out[k], k).toMatchObject({ ok: false, error: { code: expect.stringMatching(/not_found/) } });
    }
    expect(JSON.stringify(out.list)).not.toContain(out.pauseId);
    expect(out.direct).toEqual([]);
    expect(JSON.stringify(out.returns)).not.toContain(P1.enrolmentId);
  });
});

describe("a paused student in the portal and the staff absence form", () => {
  it("the portal timetable leaves the paused days out and shows them again when the pause is cancelled", async () => {
    const acc = A.records.portalAccount.id;
    const FROM = addDays(todayIn(TZ), 1);
    const TO = addDays(todayIn(TZ), 10);
    const out = await inRollback(asReq(ctxOf("owner")), async (tx) => {
      await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship) values (${A.id}, ${P1.studentId}, ${A.records.portalAccount.guardianId}, 'mother') on conflict do nothing`);
      await tx.execute(sql`insert into portal_account_student (tenant_id, portal_account_id, student_id) values (${A.id}, ${acc}, ${P1.studentId}) on conflict do nothing`);
      // The portal lists the sessions from today on: the class's sessions are moved ahead of now() (rolled back) and
      // the pause covers the first week of them, whatever the date of the run.
      await keepClassSessionsAhead(tx, C1.id, 1);
      const days = async () => {
        await setRequestContext(tx, anonymousContext(A.id));
        const s = await portalStudentSessions(tx, acc, P1.studentId, TZ, 50);
        await setRequestContext(tx, asReq(ctxOf("owner")));
        return s.map((x) => x.date.split("/").reverse().join("-"));
      };
      const before = await days();
      const made = await pauseEnrolment({ tx }, ctxOf("owner"), { ...body, startsOn: FROM, endsOn: TO });
      if (!made.ok) throw new Error(JSON.stringify(made));
      const during = await days();
      const id = made.data.pauseId;
      await cancelPause({ tx }, ctxOf("owner"), { pauseId: id, version: made.data.version });
      const after = await days();
      return { before, during, after };
    });
    const inPause = (d: string) => d >= FROM && d <= TO;
    expect(out.before.some(inPause), "fixture has a session in the window").toBe(true);
    expect(out.during.some(inPause)).toBe(false);
    expect(out.during).toEqual(out.before.filter((d) => !inPause(d)));
    expect(out.after).toEqual(out.before);
  });

  it("the portal absence form (app_portal_absence_sessions) has no session on a paused day", async () => {
    const acc = A.records.portalAccount.id;
    const out = await inRollback(asReq(ctxOf("owner")), async (tx) => {
      await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship) values (${A.id}, ${P1.studentId}, ${A.records.portalAccount.guardianId}, 'mother') on conflict do nothing`);
      await tx.execute(sql`insert into portal_account_student (tenant_id, portal_account_id, student_id) values (${A.id}, ${acc}, ${P1.studentId}) on conflict do nothing`);
      const q = async () => {
        await setRequestContext(tx, anonymousContext(A.id));
        const r = await rows<{ session_day: string }>(tx, sql`select session_day::text from app_portal_absence_sessions(${acc}::uuid, ${P1.studentId}::uuid, '2027-01-01'::date, '2027-01-31'::date)`);
        await setRequestContext(tx, asReq(ctxOf("owner")));
        return r;
      };
      const before = (await q()).map((r) => r.session_day);
      const made = await pauseEnrolment({ tx }, ctxOf("owner"), body);
      if (!made.ok) throw new Error(JSON.stringify(made));
      return { before, during: (await q()).map((r) => r.session_day) };
    });
    expect(out.before.some((d) => d >= "2027-01-04" && d <= "2027-01-10")).toBe(true);
    expect(out.during).toEqual(out.before.filter((d) => d < "2027-01-04" || d > "2027-01-10"));
  });
});
