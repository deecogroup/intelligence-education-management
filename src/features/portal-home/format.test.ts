import { describe, expect, it } from "vitest";
import type { PortalEnrolmentTuition } from "@/features/portal-payments/format";
import type { PortalMakeupCredit } from "@/features/portal-attendance/format";
import type { PortalSessionView } from "@/features/portal-timetable/format";
import { balanceSummary, creditSummary, homeworkDueFromRows, nextSession, weekEnd } from "./format";

const session = (id: string, cancelled: boolean): PortalSessionView => ({
  id,
  className: "Lớp mẫu",
  date: "07/12/2026",
  weekday: 1,
  startTime: "18:00",
  endTime: "19:30",
  cancelled,
  moved: false,
  makeup: false,
  branchName: "Chi nhánh mẫu",
  roomName: null,
  teacherName: null,
  originalDate: null,
  originalStartTime: null,
  added: null,
  roomChanged: false,
  substitute: false,
});

describe("nextSession", () => {
  it("skips cancelled sessions and is null when none is left", () => {
    expect(nextSession([session("a", true), session("b", false), session("c", false)])?.id).toBe("b");
    expect(nextSession([session("a", true)])).toBeNull();
    expect(nextSession([])).toBeNull();
  });
});

describe("homeworkDueFromRows", () => {
  const row = (title: string, dueDate: string, classSessionId = "s1") => ({ exerciseId: `e-${title}`, classSessionId, className: "Lớp mẫu", title, dueDate });
  it("covers today and the six days after", () => {
    expect(weekEnd("2026-12-10")).toBe("2026-12-16");
    expect(weekEnd("2026-12-28")).toBe("2027-01-03");
  });
  it("maps rows, counts days from today and keeps the database order", () => {
    const out = homeworkDueFromRows([row("Nay", "2026-12-10", "s2"), row("Mai", "2026-12-11"), row("Mai B", "2026-12-11", "s3"), row("Sau", "2026-12-16")], "2026-12-10");
    expect(out.map((h) => [h.title, h.inDays, h.sessionId])).toEqual([
      ["Nay", 0, "s2"],
      ["Mai", 1, "s1"],
      ["Mai B", 1, "s3"],
      ["Sau", 6, "s1"],
    ]);
    expect(out[0]).toEqual({ sessionId: "s2", className: "Lớp mẫu", title: "Nay", dueDate: "2026-12-10", inDays: 0 });
  });
  it("crosses a month and year end", () => {
    expect(homeworkDueFromRows([row("Tết", "2027-01-02")], "2026-12-28")[0].inDays).toBe(5);
  });
  it("is empty without rows", () => {
    expect(homeworkDueFromRows([], "2026-12-10")).toEqual([]);
  });
});

const credit = (status: PortalMakeupCredit["status"], validUntil: string | null): PortalMakeupCredit => ({
  id: `${status}-${validUntil}`,
  status,
  courseName: "Khóa mẫu",
  missedOn: "2026-12-01",
  missedClassName: "Lớp mẫu",
  validUntil,
  scheduled: null,
});

describe("creditSummary", () => {
  it("counts only unused credits and names the earliest last day", () => {
    expect(creditSummary([credit("available", "2026-12-31"), credit("available", "2026-12-20"), credit("used", "2026-12-01"), credit("scheduled", null)])).toEqual({
      available: 2,
      soonestValidUntil: "2026-12-20",
    });
    expect(creditSummary([])).toEqual({ available: 0, soonestValidUntil: null });
  });
});

const tuition = (o: Partial<PortalEnrolmentTuition>): PortalEnrolmentTuition => ({
  enrolmentId: "e",
  courseName: "Khóa mẫu",
  branchName: "Chi nhánh mẫu",
  enrolmentStatus: "active",
  startDate: "2026-09-01",
  endDate: null,
  agreedPriceVnd: 10_000_000,
  releasedVnd: 0,
  dueVnd: 10_000_000,
  paidVnd: 4_000_000,
  balanceVnd: 6_000_000,
  status: "partly_paid",
  nextDue: null,
  overdue: null,
  instalments: [],
  ...o,
});

describe("balanceSummary", () => {
  it("is null without enrolments", () => {
    expect(balanceSummary([])).toBeNull();
  });
  it("adds what is owed, keeps paid-ahead apart and picks the earliest instalment", () => {
    const s = balanceSummary([
      tuition({ balanceVnd: 6_000_000, nextDue: { date: "2026-12-20", amountVnd: 3_000_000 }, overdue: { amountVnd: 1_000_000, since: "2026-12-01", days: 9 } }),
      tuition({ enrolmentId: "f", balanceVnd: 500_000, nextDue: { date: "2026-12-15", amountVnd: 500_000 } }),
      tuition({ enrolmentId: "g", balanceVnd: -200_000 }),
    ]);
    expect(s).toEqual({ owedVnd: 6_500_000, creditVnd: 200_000, overdueVnd: 1_000_000, nextDue: { date: "2026-12-15", amountVnd: 500_000 }, noPrice: false });
  });
  it("flags enrolments with no price", () => {
    expect(balanceSummary([tuition({ agreedPriceVnd: null, balanceVnd: null, status: "no_price" })])?.noPrice).toBe(true);
  });
});
