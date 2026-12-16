// Which student Server Actions run the per-enrolment overdue sync afterwards, and for which
// enrolments (issue #257 AC1, review N2): payments and the other commands that change what an
// enrolment owes or when (schedule edits, pauses) go through runThenSyncOverdue; marking a
// student as left does not (it changes no enrolment and no money row).
import { beforeEach, describe, expect, it, vi } from "vitest";

const { m, command } = vi.hoisted(() => {
  const m = { revalidated: [] as string[], synced: [] as string[][], calls: [] as string[], results: {} as Record<string, unknown> };
  const command = (name: string) => async () => {
    m.calls.push(name);
    return m.results[name] ?? { ok: true, data: {} };
  };
  return { m, command };
});

vi.mock("next/cache", () => ({ revalidatePath: (path: string) => m.revalidated.push(path) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/audit", () => ({ auditRequestFromHeaders: () => ({ ip: null, userAgent: null }) }));
vi.mock("@/lib/auth", () => ({ requireStaff: async () => ({ ctx: { tenantId: "t1" }, tenantId: "t1", role: "owner" }) }));
vi.mock("@/lib/permissions", () => ({ handleStaffAction: (fn: () => Promise<unknown>) => fn() }));
vi.mock("@/db", () => ({ withTenant: (_ctx: unknown, fn: (tx: unknown) => Promise<unknown>) => fn({}) }));
vi.mock("@/features/follow-ups/after-payment", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/features/follow-ups/after-payment")>();
  return {
    ...real,
    runThenSyncOverdue: async (
      _deps: unknown,
      _session: unknown,
      run: () => Promise<{ ok: boolean; data?: unknown }>,
      ids: (v: unknown) => readonly string[],
    ) => {
      const r = await run();
      if (r.ok) m.synced.push([...ids(r.data)]);
      return r;
    },
  };
});
vi.mock("@/features/payment-schedules/service", () => ({ savePaymentSchedule: command("savePaymentSchedule") }));
vi.mock("@/features/pauses/service", () => ({
  pauseEnrolment: command("pauseEnrolment"),
  changePauseEnd: command("changePauseEnd"),
  cancelPause: command("cancelPause"),
  endPauseToday: command("endPauseToday"),
}));
vi.mock("@/features/refunds/service", () => ({
  markStudentLeft: command("markStudentLeft"),
  decideEnrolmentRefund: command("decideEnrolmentRefund"),
  proposeEnrolmentRefund: command("proposeEnrolmentRefund"),
  requestEnrolmentRefund: command("requestEnrolmentRefund"),
}));
vi.mock("@/features/students/service", () => ({}));
vi.mock("@/features/absences/service", () => ({}));
vi.mock("@/features/enrolments/service", () => ({ createEnrolment: command("createEnrolment") }));
vi.mock("@/features/payments/service", () => ({}));
vi.mock("@/features/transfers/service", () => ({}));

import {
  cancelPauseAction,
  createEnrolmentAction,
  changePauseEndAction,
  endPauseTodayAction,
  markStudentLeftAction,
  refreshStudentPagesAction,
  pauseEnrolmentAction,
  savePaymentScheduleAction,
} from "./actions";

const E = "3F2504E0-4F89-41D3-9A0C-0305E82C3301";
const E2 = "6ba7b810-9dad-41d1-80b4-00c04fd430c8";

beforeEach(() => {
  m.synced = [];
  m.revalidated = [];
  m.calls = [];
  m.results = {};
});

describe("student actions and the overdue sync (#257 review N2)", () => {
  it("a saved payment schedule syncs its enrolment (from the accepted input, lower-cased)", async () => {
    m.results.savePaymentSchedule = { ok: true, data: { stamp: "1", changed: true } };
    await savePaymentScheduleAction({ enrolmentId: E, stamp: "1", instalments: [] });
    expect(m.calls).toEqual(["savePaymentSchedule"]);
    expect(m.synced).toEqual([[E.toLowerCase()]]);
  });

  it("a refused schedule save syncs nothing", async () => {
    m.results.savePaymentSchedule = { ok: false, error: { code: "conflict.stale" } };
    await savePaymentScheduleAction({ enrolmentId: E });
    expect(m.synced).toEqual([]);
  });

  it("pausing and the three pause changes sync the pause's enrolment from the command's result", async () => {
    const done = { ok: true, data: { pauseId: "p1", enrolmentId: E2, version: 2, cancelled: false } };
    m.results = { pauseEnrolment: done, changePauseEnd: done, cancelPause: done, endPauseToday: done };
    await pauseEnrolmentAction({ enrolmentId: E2 });
    await changePauseEndAction({ pauseId: "p1" });
    await cancelPauseAction({ pauseId: "p1" });
    await endPauseTodayAction({ pauseId: "p1" });
    expect(m.calls).toEqual(["pauseEnrolment", "changePauseEnd", "cancelPause", "endPauseToday"]);
    expect(m.synced).toEqual([[E2], [E2], [E2], [E2]]);
  });

  it("a refused pause change syncs nothing", async () => {
    m.results.cancelPause = { ok: false, error: { code: "pause.cancelled" } };
    await cancelPauseAction({ pauseId: "p1" });
    expect(m.synced).toEqual([]);
  });

  it("marking a student as left runs no overdue sync", async () => {
    m.results.markStudentLeft = { ok: true, data: { studentId: "s1" } };
    await markStudentLeftAction({ studentId: "s1" });
    expect(m.calls).toEqual(["markStudentLeft"]);
    expect(m.synced).toEqual([]);
  });

  // Issue #314: a write revalidates the student pages (no client router.refresh(), which would count as a view).
  it("a saved schedule revalidates the student pages; a refusal does not", async () => {
    m.results.savePaymentSchedule = { ok: true, data: { stamp: "1", changed: true } };
    await savePaymentScheduleAction({ enrolmentId: E, stamp: "1", instalments: [] });
    expect(m.revalidated).toEqual(["/staff/students"]);
    m.revalidated = [];
    m.results.savePaymentSchedule = { ok: false, error: { code: "conflict.stale" } };
    await savePaymentScheduleAction({ enrolmentId: E });
    expect(m.revalidated).toEqual([]);
  });

  it("a pause keeps the dialog's success message: the write does not revalidate, the close does", async () => {
    m.results.pauseEnrolment = { ok: true, data: { pauseId: "p1", enrolmentId: E2, version: 2, cancelled: false } };
    await pauseEnrolmentAction({ enrolmentId: E2 });
    expect(m.revalidated).toEqual([]);
    await refreshStudentPagesAction();
    expect(m.revalidated).toEqual(["/staff/students"]);
  });
});

describe("enrol action (#473)", () => {
  it("a saved enrolment redirects to the student's profile and revalidates", async () => {
    m.results.createEnrolment = { ok: true, data: { id: "e1", studentId: "s1" } };
    await expect(createEnrolmentAction({})).rejects.toMatchObject({ digest: expect.stringContaining("/staff/students/s1") });
    expect(m.revalidated).toEqual(["/staff/students"]);
  });

  it("a refusal is returned, not redirected", async () => {
    m.results.createEnrolment = { ok: false, error: { code: "enrolments.overdue_blocked" } };
    expect(await createEnrolmentAction({})).toEqual({ ok: false, error: { code: "enrolments.overdue_blocked" } });
    expect(m.revalidated).toEqual([]);
  });
});
