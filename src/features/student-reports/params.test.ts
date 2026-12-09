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

describe("hide", () => {
  it("is parsed against the registry and round-trips through the query", () => {
    expect(parseStudentReportParams({ hide: "left,bogus" }, NOW).hidden).toEqual(["left"]);
    expect(parseStudentReportParams({}, NOW).hidden).toEqual([]);
    expect(studentReportQuery({ from: "2026-01", hide: ["renewal", "left"] })).toBe("?from=2026-01&hide=renewal%2Cleft");
    expect(studentReportQuery({ hide: [] })).toBe("");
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

describe("queries", () => {
  it("builds the report and list query strings", () => {
    expect(studentReportQuery({})).toBe("");
    expect(studentReportQuery({ branchId: UUID, from: "2026-01", to: "2026-02" })).toBe(`?branch=${UUID}&from=2026-01&to=2026-02`);
    expect(studentReportListQuery({ kind: "left", month: "2026-02", leavingReason: "none", from: "2026-01", to: "2026-03" })).toBe("?kind=left&month=2026-02&reason=none&from=2026-01&to=2026-03");
    expect(studentReportListQuery({ kind: "new", from: "2026-01", to: "2026-03", hide: ["left"] })).toBe("?kind=new&from=2026-01&to=2026-03&hide=left");
    expect(parseStudentReportListParams({ kind: "new", hide: "left,bogus" }, "2026-03").hidden).toEqual(["left"]);
    expect(studentReportListQuery({ kind: "new", leavingReason: "price", from: "2026-01", to: "2026-03" })).toBe("?kind=new&from=2026-01&to=2026-03");
  });
});
