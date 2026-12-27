import { describe, expect, it } from "vitest";
import { weeklySummaryDue, type WeeklySummarySchedule } from "./schedule";

const ZONE = "Asia/Ho_Chi_Minh"; // UTC+7, no daylight saving
const MONDAY_0730: WeeklySummarySchedule = { enabled: true, weekday: "monday", minute: 450 };
// 2026-12-21 is a Monday. Local times below are written as UTC minus seven hours.
const at = (iso: string) => new Date(iso);

describe("weeklySummaryDue (#162, ADR 0023 §2)", () => {
  it("is not due one minute before the chosen time", () => {
    expect(weeklySummaryDue(MONDAY_0730, at("2026-12-21T00:29:00Z"), ZONE)).toBeNull(); // 07:29 local
  });

  it("is due at the chosen time and returns the Monday of the week that has just ended", () => {
    expect(weeklySummaryDue(MONDAY_0730, at("2026-12-21T00:30:00Z"), ZONE)).toEqual({ weekStart: "2026-12-14" }); // 07:30
  });

  it("is still due late the same local day (a worker that was down catches up)", () => {
    expect(weeklySummaryDue(MONDAY_0730, at("2026-12-21T16:59:00Z"), ZONE)).toEqual({ weekStart: "2026-12-14" }); // 23:59
  });

  it("is not due after local midnight: that week is skipped", () => {
    expect(weeklySummaryDue(MONDAY_0730, at("2026-12-21T17:00:00Z"), ZONE)).toBeNull(); // Tuesday 00:00 local
  });

  it("reads the day in the center's zone: Sunday evening in UTC is already Monday there", () => {
    // Sunday 2026-12-20 18:00 UTC = Monday 01:00 local: before 07:30, so not yet; at 00:30 UTC Monday it is.
    expect(weeklySummaryDue(MONDAY_0730, at("2026-12-20T18:00:00Z"), ZONE)).toBeNull();
    expect(weeklySummaryDue({ ...MONDAY_0730, minute: 0 }, at("2026-12-20T18:00:00Z"), ZONE)).toEqual({ weekStart: "2026-12-14" });
  });

  it("does not use the UTC day: Monday 03:00 UTC is Monday locally, Monday 20:00 UTC is Tuesday locally", () => {
    expect(weeklySummaryDue(MONDAY_0730, at("2026-12-21T03:00:00Z"), ZONE)).not.toBeNull();
    expect(weeklySummaryDue(MONDAY_0730, at("2026-12-21T20:00:00Z"), ZONE)).toBeNull();
  });

  it("follows another weekday and still summarises the last whole Monday to Sunday", () => {
    const friday = { enabled: true, weekday: "friday" as const, minute: 600 };
    expect(weeklySummaryDue(friday, at("2026-12-25T03:00:00Z"), ZONE)).toEqual({ weekStart: "2026-12-14" }); // Friday 10:00
    expect(weeklySummaryDue(friday, at("2026-12-21T03:00:00Z"), ZONE)).toBeNull(); // Monday
    const sunday = { enabled: true, weekday: "sunday" as const, minute: 0 };
    expect(weeklySummaryDue(sunday, at("2026-12-27T01:00:00Z"), ZONE)).toEqual({ weekStart: "2026-12-14" }); // Sunday 08:00
  });

  it("is never due while the summary is off", () => {
    expect(weeklySummaryDue({ ...MONDAY_0730, enabled: false }, at("2026-12-21T01:00:00Z"), ZONE)).toBeNull();
  });

  it("crosses a year end", () => {
    expect(weeklySummaryDue(MONDAY_0730, at("2027-01-04T01:00:00Z"), ZONE)).toEqual({ weekStart: "2026-12-28" });
  });

  it("works in a zone behind UTC", () => {
    // Monday 2026-12-21 07:30 in Los Angeles (UTC-8) is 15:30 UTC.
    expect(weeklySummaryDue(MONDAY_0730, at("2026-12-21T15:29:00Z"), "America/Los_Angeles")).toBeNull();
    expect(weeklySummaryDue(MONDAY_0730, at("2026-12-21T15:30:00Z"), "America/Los_Angeles")).toEqual({ weekStart: "2026-12-14" });
  });
});
