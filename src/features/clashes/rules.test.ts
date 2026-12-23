import { describe, expect, it } from "vitest";
import { availabilityProblem, capacityClash, sortClashes, summarize, teacherConflict, type AvailabilityRow } from "./rules";
import type { Clash } from "./types";

const at = (hhmm: string) => new Date(`2027-03-01T${hhmm}:00Z`);
const slot = (from: string, to: string, branchId = "b1") => ({ startsAt: at(from), endsAt: at(to), branchId });

describe("teacherConflict (defaults row 12)", () => {
  it("overlap clashes, at the same branch and at another", () => {
    expect(teacherConflict(slot("10:00", "11:00"), slot("10:30", "11:30"), 30)).toEqual({ travel: false });
    expect(teacherConflict(slot("10:00", "11:00"), slot("10:30", "11:30", "b2"), 30)).toEqual({ travel: false });
    expect(teacherConflict(slot("10:00", "11:00"), slot("10:00", "11:00"), 30)).toEqual({ travel: false });
    // one inside the other
    expect(teacherConflict(slot("10:00", "12:00"), slot("10:30", "11:00"), 30)).toEqual({ travel: false });
  });

  it("same branch back to back is fine, with no buffer", () => {
    expect(teacherConflict(slot("10:00", "11:00"), slot("11:00", "12:00"), 30)).toBeNull();
    expect(teacherConflict(slot("11:00", "12:00"), slot("10:00", "11:00"), 30)).toBeNull();
    expect(teacherConflict(slot("10:00", "11:00"), slot("11:10", "12:00"), 30)).toBeNull();
  });

  it("another branch: 29 minutes apart clashes (travel), exactly 30 is allowed, 31 is allowed", () => {
    // the other item ends before the proposal
    expect(teacherConflict(slot("11:29", "12:30"), slot("10:00", "11:00", "b2"), 30)).toEqual({ travel: true });
    expect(teacherConflict(slot("11:30", "12:30"), slot("10:00", "11:00", "b2"), 30)).toBeNull();
    expect(teacherConflict(slot("11:31", "12:30"), slot("10:00", "11:00", "b2"), 30)).toBeNull();
    // the other item starts after the proposal
    expect(teacherConflict(slot("10:00", "11:00"), slot("11:29", "12:30", "b2"), 30)).toEqual({ travel: true });
    expect(teacherConflict(slot("10:00", "11:00"), slot("11:30", "12:30", "b2"), 30)).toBeNull();
  });

  it("back to back at another branch is a travel clash; the buffer is a setting (0 means none, 60 is longer)", () => {
    expect(teacherConflict(slot("11:00", "12:00"), slot("10:00", "11:00", "b2"), 30)).toEqual({ travel: true });
    expect(teacherConflict(slot("11:00", "12:00"), slot("10:00", "11:00", "b2"), 0)).toBeNull();
    expect(teacherConflict(slot("11:45", "12:45"), slot("10:00", "11:00", "b2"), 60)).toEqual({ travel: true });
    expect(teacherConflict(slot("12:00", "13:00"), slot("10:00", "11:00", "b2"), 60)).toBeNull();
  });
});

describe("availabilityProblem (defaults row 225)", () => {
  const row = (over: Partial<AvailabilityRow>): AvailabilityRow => ({ weekday: 1, kind: "available", startTime: "08:00:00", endTime: "12:00:00", validFrom: "2027-01-01", validTo: null, ...over });
  const monday = { date: "2027-03-01", weekday: 1, startTime: "09:00", endTime: "10:30" };

  it("no availability recorded: no warning", () => {
    expect(availabilityProblem([], monday)).toBeNull();
  });
  it("a session inside an available range is fine; outside it, or across its end, is outside_hours", () => {
    expect(availabilityProblem([row({})], monday)).toBeNull();
    expect(availabilityProblem([row({})], { ...monday, startTime: "18:00", endTime: "19:30" })).toBe("outside_hours");
    expect(availabilityProblem([row({})], { ...monday, startTime: "11:00", endTime: "12:30" })).toBe("outside_hours");
    expect(availabilityProblem([row({})], { ...monday, startTime: "08:00", endTime: "12:00" })).toBeNull();
  });
  it("any valid available row makes a weekday without one outside_hours", () => {
    expect(availabilityProblem([row({})], { ...monday, date: "2027-03-02", weekday: 2 })).toBe("outside_hours");
  });
  it("two ranges: a session must fit entirely in one of them", () => {
    const rows = [row({}), row({ startTime: "14:00", endTime: "18:00" })];
    expect(availabilityProblem(rows, { ...monday, startTime: "15:00", endTime: "16:00" })).toBeNull();
    expect(availabilityProblem(rows, { ...monday, startTime: "11:30", endTime: "14:30" })).toBe("outside_hours");
  });
  it("a whole-day day off, or one overlapping the session, is day_off; one that does not overlap is not", () => {
    expect(availabilityProblem([row({ kind: "day_off", startTime: null, endTime: null })], monday)).toBe("day_off");
    expect(availabilityProblem([row({ kind: "day_off", startTime: "10:00", endTime: "11:00" })], monday)).toBe("day_off");
    expect(availabilityProblem([row({ kind: "day_off", startTime: "10:30", endTime: "11:00" })], monday)).toBeNull();
    expect(availabilityProblem([row({ kind: "day_off", weekday: 2, startTime: null, endTime: null })], monday)).toBeNull();
  });
  it("only rows valid on the date count (from and to included)", () => {
    const off = row({ kind: "day_off", startTime: null, endTime: null, validFrom: "2027-03-01", validTo: "2027-03-01" });
    expect(availabilityProblem([off], monday)).toBe("day_off");
    expect(availabilityProblem([off], { ...monday, date: "2027-03-08" })).toBeNull();
    expect(availabilityProblem([row({ validFrom: "2027-03-02" })], { ...monday, startTime: "18:00", endTime: "19:00" })).toBeNull();
    expect(availabilityProblem([row({ validTo: "2027-02-28" })], { ...monday, startTime: "18:00", endTime: "19:00" })).toBeNull();
  });
});

describe("capacityClash (defaults row 24)", () => {
  it("more than the room holds blocks, whatever the class maximum", () => {
    expect(capacityClash(13, 20, 12)).toEqual({ severity: "block" });
    expect(capacityClash(13, null, 12)).toEqual({ severity: "block" });
  });
  it("more than the class maximum but within the room is a warning", () => {
    expect(capacityClash(11, 10, 12)).toEqual({ severity: "warning" });
    expect(capacityClash(11, 10, null)).toEqual({ severity: "warning" });
  });
  it("a roster already over the room is a warning when the edit keeps the room (#311 item 6), a block otherwise", () => {
    expect(capacityClash(13, 20, 12, true)).toEqual({ severity: "warning" });
    expect(capacityClash(13, 20, 12, false)).toEqual({ severity: "block" });
    expect(capacityClash(12, 10, 12, true)).toEqual({ severity: "warning" });
  });
  it("at the limit, or with no limits, is fine", () => {
    expect(capacityClash(12, 12, 12)).toBeNull();
    expect(capacityClash(10, 10, 12)).toBeNull();
    expect(capacityClash(50, null, null)).toBeNull();
  });
});

describe("summarize and sortClashes", () => {
  const base = { key: "1", date: "2027-03-01", startsAt: "2027-03-01T11:00:00.000Z", endsAt: "2027-03-01T12:30:00.000Z" };
  const room: Clash = { ...base, kind: "room", severity: "block", roomId: "r", with: { kind: "booking", id: "x", purpose: "meeting", startsAt: base.startsAt, endsAt: base.endsAt } };
  const teacher: Clash = { ...base, kind: "teacher", severity: "override", teacherId: "t", otherBranch: true, travel: false, with: { kind: "busy" } };
  const closed: Clash = { ...base, kind: "closed_day", severity: "warning", holidayName: "x", scope: "center" };

  it("blocked, needsOverride and canOverride", () => {
    expect(summarize([], true)).toEqual({ blocked: false, needsOverride: false, canOverride: true });
    expect(summarize([closed], false)).toEqual({ blocked: false, needsOverride: false, canOverride: false });
    expect(summarize([teacher, closed], false)).toEqual({ blocked: false, needsOverride: true, canOverride: false });
    expect(summarize([room, teacher], true)).toEqual({ blocked: true, needsOverride: true, canOverride: true });
  });
  it("orders by start, then block, override, warning, then key", () => {
    const later: Clash = { ...closed, startsAt: "2027-03-02T11:00:00.000Z" };
    const k2: Clash = { ...teacher, key: "2" };
    expect(sortClashes([later, closed, k2, teacher, room]).map((c) => `${c.startsAt.slice(8, 10)}${c.kind}${c.key}`)).toEqual([
      "01room1",
      "01teacher1",
      "01teacher2",
      "01closed_day1",
      "02closed_day1",
    ]);
  });
});
