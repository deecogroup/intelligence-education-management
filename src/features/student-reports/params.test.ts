import { describe, expect, it } from "vitest";
import { parseStudentReportListParams, parseStudentReportParams, studentReportListQuery, studentReportQuery } from "./params";

const NOW = "2026-06";
const UUID = "3f1b2c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";

describe("parseStudentReportParams", () => {
  it("defaults to the current month and the five before", () => {
    expect(parseStudentReportParams({}, NOW)).toMatchObject({ from: "2026-01", to: "2026-06", branchId: null, branchProblem: false });
  });
  it("swaps a reversed range and ignores months out of range or malformed", () => {
    expect(parseStudentReportParams({ from: "2026-05", to: "2026-03" }, NOW)).toMatchObject({ from: "2026-03", to: "2026-05" });
    expect(parseStudentReportParams({ from: "2020-01", to: "x" }, NOW)).toMatchObject({ from: "2026-01", to: "2026-06" });
  });
  it("flags a malformed branch", () => {
    expect(parseStudentReportParams({ branch: "nope" }, NOW)).toMatchObject({ branchId: null, branchProblem: true });
    expect(parseStudentReportParams({ branch: UUID.toUpperCase() }, NOW)).toMatchObject({ branchId: UUID, branchProblem: false });
  });
});

describe("months presets (reports.md section 1a)", () => {
  it("resolves a preset to from/to ending with the current month, and wins over from/to", () => {
    expect(parseStudentReportParams({ months: "3" }, NOW)).toMatchObject({ from: "2026-04", to: "2026-06", months: 3 });
    expect(parseStudentReportParams({ months: "1" }, NOW)).toMatchObject({ from: "2026-06", to: "2026-06", months: 1 });
    expect(parseStudentReportParams({ months: "12", from: "2026-05", to: "2026-05" }, NOW)).toMatchObject({ from: "2025-07", to: "2026-06", months: 12 });
  });
  it("defaults to 6 months and ignores an unknown preset", () => {
    expect(parseStudentReportParams({}, NOW)).toMatchObject({ from: "2026-01", to: "2026-06", months: 6 });
    expect(parseStudentReportParams({ months: "7" }, NOW)).toMatchObject({ from: "2026-01", to: "2026-06", months: 6 });
  });
  it("a custom range has no active preset, and a range equal to a preset has it", () => {
    expect(parseStudentReportParams({ from: "2026-03", to: "2026-05" }, NOW).months).toBeNull();
    expect(parseStudentReportParams({ from: "2026-04", to: "2026-06" }, NOW).months).toBe(3);
  });
});

describe("parseStudentReportListParams", () => {
  it("needs a known kind", () => {
    expect(parseStudentReportListParams({}, NOW)).toMatchObject({ kind: null, problem: true });
    expect(parseStudentReportListParams({ kind: "renewal" }, NOW)).toMatchObject({ kind: "renewal", month: null, leavingReason: null, problem: false });
  });
  it("takes a month only inside the range", () => {
    expect(parseStudentReportListParams({ kind: "new", month: "2026-03" }, NOW)).toMatchObject({ month: "2026-03", problem: false });
    expect(parseStudentReportListParams({ kind: "new", month: "2026-12" }, NOW)).toMatchObject({ month: null, problem: true });
  });
  it("takes a reason for leavers only", () => {
    expect(parseStudentReportListParams({ kind: "left", reason: "price" }, NOW)).toMatchObject({ leavingReason: "price", problem: false });
    expect(parseStudentReportListParams({ kind: "left", reason: "none" }, NOW)).toMatchObject({ leavingReason: "none", problem: false });
    expect(parseStudentReportListParams({ kind: "left", reason: "bogus" }, NOW)).toMatchObject({ leavingReason: null, problem: true });
    expect(parseStudentReportListParams({ kind: "new", reason: "price" }, NOW)).toMatchObject({ leavingReason: null, problem: true });
  });
});

describe("consent filter (issue #158)", () => {
  it("takes consent=missing for active students of one month only", () => {
    expect(parseStudentReportListParams({ kind: "active", month: "2026-03", consent: "missing" }, NOW)).toMatchObject({ consent: "missing", problem: false });
    expect(parseStudentReportListParams({ kind: "active", consent: "missing" }, NOW)).toMatchObject({ consent: null, problem: true });
    expect(parseStudentReportListParams({ kind: "new", month: "2026-03", consent: "missing" }, NOW)).toMatchObject({ consent: null, problem: true });
    expect(parseStudentReportListParams({ kind: "active", month: "2026-03", consent: "granted" }, NOW)).toMatchObject({ consent: null, problem: true });
    expect(parseStudentReportListParams({ kind: "active", month: "2026-03" }, NOW)).toMatchObject({ consent: null, problem: false });
  });
  it("writes consent into the list query for active students only", () => {
    expect(studentReportListQuery({ kind: "active", month: "2026-03", consent: "missing", from: "2026-03", to: "2026-03" })).toBe("?kind=active&month=2026-03&consent=missing&from=2026-03&to=2026-03");
    expect(studentReportListQuery({ kind: "new", month: "2026-03", consent: "missing", from: "2026-03", to: "2026-03" })).toBe("?kind=new&month=2026-03&from=2026-03&to=2026-03");
  });
});

describe("queries", () => {
  it("builds the report and list query strings", () => {
    expect(studentReportQuery({})).toBe("");
    expect(studentReportQuery({ branchId: UUID, from: "2026-01", to: "2026-02" })).toBe(`?branch=${UUID}&from=2026-01&to=2026-02`);
    expect(studentReportListQuery({ kind: "left", month: "2026-02", leavingReason: "none", from: "2026-01", to: "2026-03" })).toBe("?kind=left&month=2026-02&reason=none&from=2026-01&to=2026-03");
    expect(studentReportListQuery({ kind: "new", from: "2026-01", to: "2026-03" })).toBe("?kind=new&from=2026-01&to=2026-03");
    expect(studentReportListQuery({ kind: "new", leavingReason: "price", from: "2026-01", to: "2026-03" })).toBe("?kind=new&from=2026-01&to=2026-03");
  });
});

describe("the course and level filter of the list (#505)", () => {
  it("reads course (a uuid) and level for active, new and left only", () => {
    expect(parseStudentReportListParams({ kind: "left", month: "2026-05", course: UUID.toUpperCase() }, NOW)).toMatchObject({ courseId: UUID, level: null, problem: false });
    expect(parseStudentReportListParams({ kind: "active", level: "a1" }, NOW)).toMatchObject({ courseId: null, level: "a1", problem: false });
    expect(parseStudentReportListParams({ kind: "new", course: UUID, level: "a1" }, NOW)).toMatchObject({ courseId: UUID, level: null });
  });
  it("is a problem for a kind without the filter, a bad course or an over-long level", () => {
    expect(parseStudentReportListParams({ kind: "renewal", course: UUID }, NOW).problem).toBe(true);
    expect(parseStudentReportListParams({ kind: "left", course: "not-a-uuid" }, NOW).problem).toBe(true);
    expect(parseStudentReportListParams({ kind: "left", level: "x".repeat(81) }, NOW).problem).toBe(true);
    expect(parseStudentReportListParams({ kind: "left" }, NOW)).toMatchObject({ courseId: null, level: null, problem: false });
  });
  it("writes the filter into the list link for those kinds only", () => {
    expect(studentReportListQuery({ kind: "left", month: "2026-02", courseId: UUID, from: "2026-02", to: "2026-02" })).toBe(`?kind=left&month=2026-02&course=${UUID}&from=2026-02&to=2026-02`);
    expect(studentReportListQuery({ kind: "active", level: "a1", from: "2026-02", to: "2026-02" })).toBe("?kind=active&level=a1&from=2026-02&to=2026-02");
    expect(studentReportListQuery({ kind: "renewal", courseId: UUID, from: "2026-02", to: "2026-02" })).toBe("?kind=renewal&from=2026-02&to=2026-02");
  });
});
